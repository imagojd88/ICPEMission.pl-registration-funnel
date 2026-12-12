import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PaymentPlanService } from '../registrations/payment-plan.service';
import { titleFor } from '../registrations/registrations.service';
import { toGrosze } from '../shared';
import { stripeConfig } from './stripe-config';
import { StripeEvent, verifyStripeEvent } from './stripe-verify';
import { isStripeId, parseStripeRefund, parseStripeSession } from './stripe.service';
import { OnlinePaymentsService, StripeBookOutcome } from './online-payments.service';
import { PaymentFeesService } from './payment-fees.service';
import { REFUND_STALE_MS, RefundsService } from './refunds.service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;
type Outcome = 'booked' | 'duplicate' | 'ignored' | 'alert';

/** Zdarzenie o obiekcie, którego wpłaty jeszcze nie ma (zła kolejność): przez tyle od `event.created` odpowiadamy 500. */
const OUT_OF_ORDER_RETRY_MS = 10 * 60_000;
const DISPUTE_CLOSED = ['won', 'lost', 'warning_closed'];

const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? 0));
  return Number.isFinite(n) ? n : 0;
};
const idOf = (v: unknown): string | null =>
  typeof v === 'string' && v ? v : v && typeof v === 'object' && typeof (v as { id?: unknown }).id === 'string' ? ((v as { id: string }).id) : null;
const code = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_.-]{1,80}$/.test(v) ? v : null);
const isUniqueViolation = (e: unknown) => (e as { code?: unknown } | null)?.code === 'P2002';

/** Zdarzenie przyszło przed wpłatą, której dotyczy — HTTP 500, Stripe ponowi (księgowanie jest idempotentne). */
class OutOfOrderError extends Error {}

/**
 * Webhook Stripe: weryfikacja podpisu (`stripe-verify.ts`), deduplikacja (`StripeEvent`) i obsługa zdarzeń.
 * Wpłatę księguje WYŁĄCZNIE sesja Checkout z `payment_status = paid` (`OnlinePaymentsService.bookStripeSession`);
 * `payment_intent.succeeded` nie księguje. Zdarzenia zwrotów jednej wpłaty idą w transakcji z blokadą doradczą.
 * W logach: typ zdarzenia, nasze identyfikatory, stały kod powodu — bez ciała, podpisu i danych płatnika.
 */
@Injectable()
export class StripeWebhookService {
  private readonly logger = new Logger('StripeWebhook');
  private lastLivemodeAlert = 0;

  constructor(
    private readonly prisma: PrismaService,
    private readonly online: OnlinePaymentsService,
    private readonly fees: PaymentFeesService,
    private readonly refunds: RefundsService,
    private readonly paymentPlan: PaymentPlanService,
    private readonly mail: NotificationsService,
  ) {}

  private get db(): Db {
    return this.prisma as Db;
  }

  /**
   * `POST /payments/webhook/stripe` → kod odpowiedzi HTTP:
   * 200 zaksięgowane / już zaksięgowane / pominięte świadomie / `livemode` niezgodne przy poprawnym podpisie;
   * 400 zły albo brakujący podpis, zły nagłówek, czas poza tolerancją, zły JSON; 503 Stripe nieskonfigurowany.
   * Błąd bazy albo zdarzenie w złej kolejności rzuca wyjątek (kontroler → 500, Stripe ponowi).
   */
  async handle(rawBody: Buffer | undefined, signature: string | undefined): Promise<200 | 400 | 503> {
    const cfg = stripeConfig();
    if (!cfg.ready) {
      this.logger.warn('Zdarzenie Stripe przy nieskonfigurowanym Stripe — odpowiedź 503 (Stripe ponowi).');
      return 503;
    }
    const v = verifyStripeEvent({ rawBody, header: signature, secret: cfg.webhookSecret, expectLivemode: cfg.env === 'live' });
    if (!v.ok) {
      if (v.reason === 'LIVEMODE_MISMATCH') {
        // Podpis poprawny, ale zdarzenie z innego trybu niż STRIPE_ENV: konfiguracja jest pomylona, ponowienia nic nie dadzą.
        this.logger.error('Zdarzenie Stripe z trybu innego niż STRIPE_ENV (poprawny podpis) — nie księgujemy. Sprawdź STRIPE_ENV i sekret webhooka.');
        if (Date.now() - this.lastLivemodeAlert > 60 * 60_000) {
          this.lastLivemodeAlert = Date.now();
          await this.alert({ reason: 'LIVEMODE_MISMATCH', provider: 'stripe' });
        }
        return 200;
      }
      // Tylko kod powodu — bez ciała i nagłówka.
      this.logger.warn(`Zdarzenie Stripe odrzucone: ${v.reason}`);
      return 400;
    }
    const ev = v.event;
    const seen = (await this.db.stripeEvent.findUnique({ where: { id: ev.id }, select: { id: true } })) as { id: string } | null;
    if (seen) return 200; // to samo zdarzenie dostarczone ponownie — bez pracy
    let outcome: Outcome;
    try {
      outcome = await this.dispatch(ev);
    } catch (e) {
      // Typ zdarzenia i ogólny powód — bez treści zdarzenia. Kontroler odpowie 500, Stripe ponowi.
      if (e instanceof OutOfOrderError) this.logger.warn(`Zdarzenie Stripe w złej kolejności (${e.message}) — odpowiedź 500, czekamy na ponowienie.`);
      else this.logger.error(`Obsługa zdarzenia Stripe ${ev.type} nieudana: ${(e as Error)?.message ?? 'błąd'}`);
      throw e;
    }
    try {
      await this.db.stripeEvent.create({
        data: { id: ev.id, type: ev.type, objectId: code(ev.object.id)?.slice(0, 190) ?? null, livemode: ev.livemode, outcome },
      });
    } catch (e) {
      if (!isUniqueViolation(e)) this.logger.error(`Zapis StripeEvent nieudany (${ev.type}): ${(e as Error).message}`);
    }
    return 200;
  }

  private async dispatch(ev: StripeEvent): Promise<Outcome> {
    const norm = (o: StripeBookOutcome): Outcome => (o === 'pending' ? 'ignored' : o);
    switch (ev.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded': {
        const s = parseStripeSession(ev.object);
        return s ? norm(await this.online.bookStripeSession(s, 'webhook', ev.id)) : 'ignored';
      }
      case 'checkout.session.async_payment_failed': {
        const s = parseStripeSession(ev.object);
        return s ? norm(await this.online.failStripeAttempt(s)) : 'ignored';
      }
      case 'checkout.session.expired': {
        const s = parseStripeSession(ev.object);
        return s ? norm(await this.online.expireStripeAttempt(s)) : 'ignored';
      }
      case 'charge.updated':
        return this.onChargeUpdated(ev);
      case 'charge.refunded':
        return this.onChargeRefunded(ev);
      case 'refund.created':
      case 'refund.updated':
      case 'refund.failed':
        return this.onRefund(ev);
      case 'charge.dispute.created':
      case 'charge.dispute.updated':
      case 'charge.dispute.closed':
      case 'charge.dispute.funds_withdrawn':
      case 'charge.dispute.funds_reinstated':
        return this.onDispute(ev);
      default:
        // m.in. `payment_intent.succeeded` — celowo nie księguje (jedno zdarzenie księgujące na płatność).
        return 'ignored';
    }
  }

  private async alert(opts: Parameters<NotificationsService['sendOnlinePaymentAlert']>[0]): Promise<void> {
    await this.mail.sendOnlinePaymentAlert(opts).catch((e: Error) => this.logger.error(`Mail do organizatora (${opts.reason}): ${e.message}`));
  }

  private async context(registrationId: string): Promise<{ eventTitle?: string; guestName?: string }> {
    const reg = (await this.db.registration
      .findUnique({ where: { id: registrationId }, select: { contact: true, instance: { select: { title: true } } } })
      .catch(() => null)) as { contact: unknown; instance: { title: unknown } | null } | null;
    if (!reg) return {};
    const c = (reg.contact ?? {}) as { firstName?: string; lastName?: string };
    return { eventTitle: titleFor(reg.instance?.title, 'pl') || undefined, guestName: `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim() || undefined };
  }

  /** Obiekt ma nasze metadane płatności (`icpe_attempt` → istniejąca próba Stripe)? */
  private async ourAttempt(object: Record<string, unknown>): Promise<{ id: string; registrationId: string } | null> {
    const m = object.metadata && typeof object.metadata === 'object' ? (object.metadata as Record<string, unknown>).icpe_attempt : null;
    if (typeof m !== 'string' || !/^icpe-[0-9a-f]{32}$/.test(m)) return null;
    return (await this.db.onlinePayment.findUnique({ where: { crc: m }, select: { id: true, registrationId: true } })) as { id: string; registrationId: string } | null;
  }

  /** Zdarzenie o NASZYM obiekcie bez zaksięgowanej wpłaty: 500 przez pierwsze 10 min, potem alert i 200. */
  private async orphan(ev: StripeEvent, attempt: { registrationId: string }, reason: string): Promise<Outcome> {
    const age = ev.created > 0 ? Date.now() - ev.created * 1000 : Number.POSITIVE_INFINITY;
    if (age < OUT_OF_ORDER_RETRY_MS) throw new OutOfOrderError(`${ev.type}: wpłata jeszcze niezaksięgowana`);
    await this.alert({ reason, provider: 'stripe', registrationId: attempt.registrationId, transactionTitle: idOf(ev.object.payment_intent) ?? undefined, ...(await this.context(attempt.registrationId)) });
    return 'alert';
  }

  /** `charge.updated`: gdy niesie transakcję salda naszej wpłaty — zapis prowizji (raz). Każde inne → pominięte. */
  private async onChargeUpdated(ev: StripeEvent): Promise<Outcome> {
    const txn = idOf(ev.object.balance_transaction);
    if (!isStripeId(txn, 'txn')) return 'ignored';
    const payment = await this.fees.paymentByIntent(idOf(ev.object.payment_intent));
    if (!payment) {
      const attempt = await this.ourAttempt(ev.object);
      return attempt ? this.orphan(ev, attempt, 'FEE_MISSING') : 'ignored';
    }
    const res = await this.fees.captureChargeTxn(payment, txn);
    return res === 'saved' ? 'booked' : res === 'exists' ? 'duplicate' : 'ignored';
  }

  /**
   * `charge.refunded` — tylko siatka bezpieczeństwa: suma zwrotów wg Stripe kontra suma naszych zwrotów DONE.
   * Nie księgujemy z niego kwot (to robią `refund.*`); różnica utrzymująca się po 10 min → alert.
   */
  private async onChargeRefunded(ev: StripeEvent): Promise<Outcome> {
    const payment = await this.fees.paymentByIntent(idOf(ev.object.payment_intent));
    if (!payment) {
      const attempt = await this.ourAttempt(ev.object);
      return attempt ? this.orphan(ev, attempt, 'REFUND_UNMATCHED') : 'ignored';
    }
    const refunded = typeof ev.object.amount_refunded === 'number' ? Math.round(ev.object.amount_refunded) : null;
    if (refunded === null) return 'ignored';
    const done = ((await this.db.paymentRefund.findMany({ where: { paymentId: payment.id, status: 'DONE' }, select: { amount: true } })) as Array<{ amount: unknown }>)
      .reduce((s, r) => s + toGrosze(num(r.amount)), 0);
    if (done === refunded) return 'duplicate';
    const age = ev.created > 0 ? Date.now() - ev.created * 1000 : Number.POSITIVE_INFINITY;
    // `refund.created` mogło jeszcze nie dojść (albo nasz zwrot z panelu właśnie się księguje) — Stripe ponowi.
    if (age < OUT_OF_ORDER_RETRY_MS) throw new OutOfOrderError('charge.refunded: suma zwrotów jeszcze niezgodna');
    await this.alert({
      reason: 'REFUND_UNMATCHED', provider: 'stripe', registrationId: payment.registrationId, transactionTitle: payment.externalId ?? undefined,
      refundAmount: refunded / 100, currency: payment.currency, testMode: !ev.livemode, ...(await this.context(payment.registrationId)),
    });
    return 'alert';
  }

  /**
   * `refund.created` / `refund.updated` / `refund.failed`. Zwrot rozpoznajemy po `metadata.icpe_refund`
   * (nasz wiersz) albo po `PaymentRefund.externalId = re_…`; zwrot bez naszych metadanych = zlecony w panelu Stripe.
   */
  private async onRefund(ev: StripeEvent): Promise<Outcome> {
    const r = parseStripeRefund(ev.object);
    if (!r) return 'ignored';
    const ownRow = r.icpeRefund && r.icpeRefund.length <= 60
      ? ((await this.db.paymentRefund.findUnique({ where: { id: r.icpeRefund }, select: { id: true, paymentId: true } })) as { id: string; paymentId: string } | null)
      : null;
    const payment = ownRow
      ? ((await this.db.payment.findUnique({
          where: { id: ownRow.paymentId },
          select: { id: true, registrationId: true, provider: true, amount: true, currency: true, status: true, externalId: true, raw: true, createdAt: true },
        })) as { id: string; registrationId: string; provider: string; amount: unknown; currency: string; status: string; externalId: string | null; raw: unknown } | null)
      : await this.fees.paymentByIntent(r.paymentIntent);
    // Zwrot płatności, której nie mamy: konto Stripe może obsługiwać coś jeszcze → pomijamy bez alertu.
    if (!payment || payment.provider !== 'stripe') return 'ignored';
    const testMode = !ev.livemode;
    const base = {
      provider: 'stripe', registrationId: payment.registrationId, transactionTitle: payment.externalId ?? undefined,
      refundAmount: r.amount / 100, currency: payment.currency, testMode,
    };
    if (r.paymentIntent && payment.externalId && r.paymentIntent !== payment.externalId) {
      await this.alert({ reason: 'REFUND_UNMATCHED', ...base, ...(await this.context(payment.registrationId)) });
      return 'alert';
    }
    const failed = ev.type === 'refund.failed' || r.status === 'failed' || r.status === 'canceled';

    type Result = { kind: 'ignored' | 'duplicate' | 'conflict' | 'done-ours' | 'done-panel' | 'reverted' | 'failed-open'; rowId?: string; wasUncertain?: boolean };
    const result = (await this.prisma.$transaction(async (txc: unknown) => {
      const tx = txc as Db;
      // Jedna wpłata naraz: zdarzenia `refund.*` tej samej wpłaty nie przeplatają się.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'icpe-payment:' + payment.id}))`;
      const rows = (await tx.paymentRefund.findMany({
        where: { paymentId: payment.id },
        select: { id: true, amount: true, status: true, externalId: true, raw: true, createdAt: true },
      })) as Array<{ id: string; amount: unknown; status: string; externalId: string | null; raw: unknown; createdAt: Date }>;
      const mine = (r.icpeRefund ? rows.find((x) => x.id === r.icpeRefund) : undefined) ?? rows.find((x) => x.externalId === r.id);
      const paymentMinor = toGrosze(num(payment.amount));
      const doneMinor = (exceptId?: string) => rows.filter((x) => x.status === 'DONE' && x.id !== exceptId).reduce((s, x) => s + toGrosze(num(x.amount)), 0);
      const close = async () => {
        await tx.payment.updateMany({ where: { id: payment.id, status: 'PAID' }, data: { status: 'REFUNDED' } });
        await tx.onlinePayment.updateMany({ where: { paymentId: payment.id, status: { not: 'REFUNDED' } }, data: { status: 'REFUNDED' } });
      };

      if (failed) {
        if (!mine) return { kind: 'ignored' };
        if (mine.status === 'FAILED') return { kind: 'duplicate' };
        const raw = { ...((mine.raw ?? {}) as Record<string, unknown>), stripeStatus: r.status ?? 'failed', failure_reason: r.failureReason, eventId: ev.id };
        if (mine.status !== 'DONE') {
          await tx.paymentRefund.updateMany({ where: { id: mine.id, status: { in: ['PENDING', 'UNCERTAIN'] } }, data: { status: 'FAILED', lockKey: null, externalId: r.id, raw } });
          return { kind: 'failed-open', rowId: mine.id };
        }
        // Zwrot był zaksięgowany, a Stripe go nie wykonał: pieniądze NIE wróciły do gościa → cofamy księgowanie.
        await tx.paymentRefund.updateMany({ where: { id: mine.id, status: 'DONE' }, data: { status: 'FAILED', lockKey: null, externalId: r.id, raw } });
        await tx.payment.updateMany({ where: { id: payment.id, status: 'REFUNDED' }, data: { status: 'PAID' } });
        await tx.onlinePayment.updateMany({ where: { paymentId: payment.id, status: 'REFUNDED' }, data: { status: 'PAID' } });
        return { kind: 'reverted', rowId: mine.id };
      }

      // `requires_action` — zwrot jeszcze nie jest przyjęty; zapamiętujemy tylko identyfikator.
      if (r.status !== 'succeeded' && r.status !== 'pending') {
        if (mine && !mine.externalId) await tx.paymentRefund.updateMany({ where: { id: mine.id }, data: { externalId: r.id } });
        return { kind: 'ignored' };
      }

      if (mine) {
        if (mine.status === 'DONE') {
          const prev = (mine.raw ?? {}) as Record<string, unknown>;
          if (!mine.externalId || prev.stripeStatus !== r.status) {
            await tx.paymentRefund.updateMany({ where: { id: mine.id, status: 'DONE' }, data: { externalId: r.id, raw: { ...prev, stripeStatus: r.status } } });
          }
          return { kind: 'duplicate', rowId: mine.id };
        }
        // Wiersz oznaczony jako nieudany / niewykonany, a Stripe pokazuje zwrot → nie zgadujemy, alert.
        if (mine.status === 'FAILED') return { kind: 'conflict' };
        if (doneMinor(mine.id) + toGrosze(num(mine.amount)) > paymentMinor) return { kind: 'conflict' };
        const wasUncertain = mine.status === 'UNCERTAIN' || Date.now() - mine.createdAt.getTime() > REFUND_STALE_MS;
        const upd = (await tx.paymentRefund.updateMany({
          where: { id: mine.id, status: { in: ['PENDING', 'UNCERTAIN'] } },
          data: { status: 'DONE', lockKey: null, externalId: r.id, raw: { ...((mine.raw ?? {}) as Record<string, unknown>), stripeStatus: r.status, eventId: ev.id } },
        })) as { count: number };
        if (upd.count === 0) return { kind: 'duplicate', rowId: mine.id };
        if (doneMinor(mine.id) + toGrosze(num(mine.amount)) === paymentMinor) await close();
        return { kind: 'done-ours', rowId: mine.id, wasUncertain };
      }

      // Zwrot zlecony w panelu Stripe (bez naszych metadanych, bez wiersza z tym `re_…`).
      if (r.currency && r.currency !== String(payment.currency || 'PLN').toUpperCase()) return { kind: 'conflict' };
      if (!(r.amount > 0) || doneMinor() + r.amount > paymentMinor) return { kind: 'conflict' };
      const created = (await tx.paymentRefund.create({
        data: {
          paymentId: payment.id,
          registrationId: payment.registrationId,
          amount: r.amount / 100,
          currency: String(payment.currency || 'PLN').toUpperCase(),
          status: 'DONE',
          source: 'stripe-webhook',
          externalId: r.id,
          createdBy: 'stripe',
          testMode,
          raw: { stripeStatus: r.status, eventId: ev.id },
        },
        select: { id: true },
      })) as { id: string };
      if (doneMinor() + r.amount === paymentMinor) await close();
      return { kind: 'done-panel', rowId: created.id };
    })) as Result;

    if (result.kind === 'ignored') return 'ignored';
    if (result.kind === 'duplicate') {
      if (result.rowId && r.balanceTransaction) void this.fees.captureRefundTxn(result.rowId, r.balanceTransaction).catch(() => undefined);
      return 'duplicate';
    }
    const ctx = await this.context(payment.registrationId);
    if (result.kind === 'conflict') {
      await this.alert({ reason: 'REFUND_UNMATCHED', ...base, ...ctx });
      return 'alert';
    }
    try {
      await this.paymentPlan.syncStatus(payment.registrationId);
    } catch (e) {
      this.logger.error(`syncStatus po zdarzeniu zwrotu Stripe (${payment.registrationId}): ${(e as Error).message}`);
    }
    if (result.kind === 'reverted' || result.kind === 'failed-open') {
      this.logger.error(`Zwrot Stripe NIEUDANY (wiersz ${result.rowId}, wpłata ${payment.id})${result.kind === 'reverted' ? ' — księgowanie zwrotu cofnięte' : ''}`);
      await this.alert({ reason: 'REFUND_FAILED', ...base, ...ctx });
      return 'booked';
    }
    this.logger.log(`Zwrot Stripe odnotowany (wiersz ${result.rowId}, wpłata ${payment.id}, ${result.kind === 'done-panel' ? 'zlecony w panelu Stripe' : 'zlecony w panelu ICPE'})`);
    if (result.rowId && r.balanceTransaction) void this.fees.captureRefundTxn(result.rowId, r.balanceTransaction).catch(() => undefined);
    if (result.kind === 'done-panel') {
      // Organizator zlecił zwrot poza systemem — mail tylko do organizatora; o mailu do gościa decyduje sam.
      await this.alert({ reason: 'REFUND_IN_STRIPE', ...base, ...ctx });
    } else if (result.wasUncertain && result.rowId) {
      // Zwrot „do wyjaśnienia” rozstrzygnięty automatycznie: mail do gościa wg wyboru admina przy zlecaniu.
      await this.refunds.afterAutoResolved(result.rowId).catch((e: Error) => this.logger.error(`Po automatycznym rozstrzygnięciu zwrotu ${result.rowId}: ${e.message}`));
    }
    return 'booked';
  }

  /**
   * Spory (chargeback) — bez automatów: znacznik na wpłacie (`raw.dispute`), mail do organizatora przy otwarciu
   * i zamknięciu, ruchy salda sporu do `PaymentFee`. NIE zmieniamy „Wpłacono”, statusu zgłoszenia ani wpłaty.
   */
  private async onDispute(ev: StripeEvent): Promise<Outcome> {
    const d = ev.object;
    if (!isStripeId(d.id, 'dp') && !isStripeId(d.id, 'du')) return 'ignored';
    const payment = await this.fees.paymentByIntent(idOf(d.payment_intent));
    if (!payment) return 'ignored';
    const status = code(d.status) ?? 'unknown';
    const amount = typeof d.amount === 'number' ? Math.round(d.amount) / 100 : null;
    const currency = (code(d.currency) ?? payment.currency).toUpperCase();
    const prevRaw = (payment.raw ?? {}) as Record<string, unknown>;
    const prev = (prevRaw.dispute ?? null) as { id?: string; openedAt?: string; closedAt?: string } | null;
    const opened = typeof d.created === 'number' ? new Date(d.created * 1000).toISOString() : prev?.openedAt ?? new Date().toISOString();
    const closed = DISPUTE_CLOSED.includes(status);
    const dispute = {
      id: String(d.id),
      status,
      amount,
      currency,
      reason: code(d.reason),
      openedAt: opened,
      ...(closed ? { closedAt: prev?.closedAt ?? new Date().toISOString() } : {}),
    };
    await this.db.payment.update({ where: { id: payment.id }, data: { raw: { ...prevRaw, dispute } } });
    if (ev.type === 'charge.dispute.funds_withdrawn' || ev.type === 'charge.dispute.funds_reinstated') {
      await this.fees.saveDisputeTxns(payment, d.balance_transactions, ev.type === 'charge.dispute.funds_reinstated');
    }
    if (ev.type === 'charge.dispute.created' || ev.type === 'charge.dispute.closed') {
      this.logger.warn(`Spór Stripe ${ev.type === 'charge.dispute.created' ? 'OTWARTY' : `ZAMKNIĘTY (${status})`} — wpłata ${payment.id}, zgłoszenie ${payment.registrationId}`);
      await this.alert({
        reason: ev.type === 'charge.dispute.created' ? 'DISPUTE_OPENED' : status === 'won' ? 'DISPUTE_WON' : status === 'lost' ? 'DISPUTE_LOST' : 'DISPUTE_CLOSED',
        provider: 'stripe', registrationId: payment.registrationId, transactionTitle: payment.externalId ?? undefined,
        paidAmount: num(payment.amount), disputeAmount: amount ?? undefined, currency: payment.currency, testMode: !ev.livemode,
        ...(await this.context(payment.registrationId)),
      });
    }
    return 'booked';
  }
}
