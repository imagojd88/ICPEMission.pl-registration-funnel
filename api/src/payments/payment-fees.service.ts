import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { titleFor } from '../registrations/registrations.service';
import { isOnlineProvider } from '../shared';
import { stripeConfig } from './stripe-config';
import { isStripeId, parseStripeBalanceTxn, StripeBalanceTxn, StripeError, StripeService } from './stripe.service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

export type FeeKind = 'charge' | 'refund' | 'dispute' | 'dispute_reversal' | 'adjustment';

interface PayRow {
  id: string;
  registrationId: string;
  provider: string;
  amount: unknown;
  currency: string;
  status: string;
  externalId: string | null;
  raw: unknown;
  createdAt: Date;
}

/** Wpłaty starsze niż to bez prowizji są doczytywane w przebiegu godzinowym. */
const SWEEP_MIN_AGE_MS = 15 * 60_000;
/** Po tylu godzinach bez prowizji — alert do organizatora (raz na wpłatę). */
const FEE_ALERT_AFTER_MS = 48 * 60 * 60_000;
const SWEEP_LIMIT = 20;

const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? 0));
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number) => Math.round(n * 100) / 100;
/** Najmniejsza jednostka → kwota (PLN / EUR / USD są dwudziesiętne; saldo konta w Polsce też). */
const major = (minor: number) => round2(minor / 100);
const isUniqueViolation = (e: unknown) => (e as { code?: unknown } | null)?.code === 'P2002';

/**
 * Prowizje i kwoty netto (tabela `PaymentFee`): jeden wiersz = jedna transakcja salda Stripe (txn_…).
 * Prowizji NIE da się odczytać w chwili księgowania (transakcja salda pojawia się później), więc jest
 * doczytywana: zaraz po zaksięgowaniu, ze zdarzenia `charge.updated`, w przebiegu godzinowym i przyciskiem
 * „Odśwież prowizję”. Zapis idempotentny (`balanceTransactionId @unique`). Nic poza identyfikatorami,
 * kwotami, walutami i typami opłat nie jest zapisywane ani logowane.
 */
@Injectable()
export class PaymentFeesService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('PaymentFees');
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<{ charges: number; refunds: number }> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly stripe: StripeService,
    private readonly mail: NotificationsService,
  ) {}

  private get db(): Db {
    return this.prisma as Db;
  }

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    // Siatka bezpieczeństwa: co godzinę (ten sam wzorzec co przypomnienia o ratach). Bez Stripe nic nie robi.
    this.timer = setInterval(() => void this.runSweep().catch(() => undefined), 60 * 60_000);
    setTimeout(() => void this.runSweep().catch(() => undefined), 5 * 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  private async save(
    p: { id: string; registrationId: string; currency: string; raw?: unknown },
    txn: StripeBalanceTxn,
    kind: FeeKind,
    chargeAmount: number,
    refundId: string | null = null,
  ): Promise<'saved' | 'exists'> {
    const chargeCurrency = String(p.currency || 'PLN').toUpperCase();
    try {
      await this.db.paymentFee.create({
        data: {
          paymentId: p.id,
          registrationId: p.registrationId,
          refundId,
          provider: 'stripe',
          kind,
          balanceTransactionId: txn.id,
          chargeCurrency,
          chargeAmount: round2(chargeAmount),
          settlementCurrency: txn.currency,
          gross: major(txn.amount),
          fee: major(txn.fee),
          net: major(txn.net),
          exchangeRate: txn.currency === chargeCurrency ? null : txn.exchangeRate,
          feeDetails: txn.feeDetails.map((d) => ({ amount: major(d.amount), currency: d.currency, type: d.type, description: d.description })),
          reportingCategory: txn.reportingCategory,
          availableOn: txn.availableOn ? new Date(txn.availableOn * 1000) : null,
          testMode: !!((p.raw ?? {}) as { testMode?: unknown }).testMode,
          occurredAt: txn.created ? new Date(txn.created * 1000) : new Date(),
        },
      });
      return 'saved';
    } catch (e) {
      if (isUniqueViolation(e)) return 'exists';
      throw e;
    }
  }

  private async stripePayment(paymentId: string): Promise<PayRow | null> {
    const p = (await this.db.payment.findUnique({
      where: { id: paymentId },
      select: { id: true, registrationId: true, provider: true, amount: true, currency: true, status: true, externalId: true, raw: true, createdAt: true },
    })) as PayRow | null;
    return p && p.provider === 'stripe' && isStripeId(p.externalId, 'pi') ? p : null;
  }

  /** Wpłata Stripe po identyfikatorze płatności (`pi_…`) — do zdarzeń `charge.*`, `refund.*`, sporów. */
  async paymentByIntent(pi: string | null | undefined): Promise<PayRow | null> {
    if (!isStripeId(pi, 'pi')) return null;
    return (await this.db.payment.findFirst({
      where: { provider: 'stripe', externalId: pi },
      select: { id: true, registrationId: true, provider: true, amount: true, currency: true, status: true, externalId: true, raw: true, createdAt: true },
    })) as PayRow | null;
  }

  /**
   * Prowizja WPŁATY: `retrievePaymentIntent` z rozwinięciem transakcji salda. Zaraz po płatności transakcja
   * może jeszcze nie istnieć → `pending` (dociągnie `charge.updated` albo przebieg godzinowy).
   */
  async captureCharge(paymentId: string): Promise<'saved' | 'exists' | 'pending' | 'skipped'> {
    const p = await this.stripePayment(paymentId);
    if (!p || !stripeConfig().ready) return 'skipped';
    const have = (await this.db.paymentFee.count({ where: { paymentId, kind: 'charge' } })) as number;
    if (have > 0) return 'exists';
    const pi = await this.stripe.retrievePaymentIntent(p.externalId as string);
    const txn = pi.balanceTxn ?? (pi.balanceTxnId && isStripeId(pi.balanceTxnId, 'txn') ? await this.stripe.retrieveBalanceTransaction(pi.balanceTxnId) : null);
    if (!txn) return 'pending';
    return this.save(p, txn, 'charge', num(p.amount));
  }

  /** `charge.updated` z ustawionym `balance_transaction`: zapis prowizji wpłaty (raz). */
  async captureChargeTxn(p: { id: string; registrationId: string; currency: string; amount: unknown; raw?: unknown }, txnId: string): Promise<'saved' | 'exists' | 'skipped'> {
    if (!isStripeId(txnId, 'txn') || !stripeConfig().ready) return 'skipped';
    const have = (await this.db.paymentFee.count({ where: { OR: [{ balanceTransactionId: txnId }, { paymentId: p.id, kind: 'charge' }] } })) as number;
    if (have > 0) return 'exists';
    return this.save(p, await this.stripe.retrieveBalanceTransaction(txnId), 'charge', num(p.amount));
  }

  /** Ruch salda ZWROTU (kwota ujemna). `txnId` z odpowiedzi `POST /v1/refunds` albo ze zdarzenia `refund.*`. */
  async captureRefundTxn(refundRowId: string, txnId: string | null | undefined): Promise<'saved' | 'exists' | 'skipped'> {
    if (!isStripeId(txnId, 'txn') || !stripeConfig().ready) return 'skipped';
    const have = (await this.db.paymentFee.count({ where: { balanceTransactionId: txnId } })) as number;
    if (have > 0) return 'exists';
    const r = (await this.db.paymentRefund.findUnique({ where: { id: refundRowId }, select: { id: true, paymentId: true, amount: true } })) as { id: string; paymentId: string; amount: unknown } | null;
    const p = r ? await this.stripePayment(r.paymentId) : null;
    if (!r || !p) return 'skipped';
    return this.save(p, await this.stripe.retrieveBalanceTransaction(txnId as string), 'refund', -num(r.amount), r.id);
  }

  /**
   * Ruchy salda SPORU — z listy `balance_transactions` obiektu sporu w zdarzeniach `charge.dispute.funds_*`
   * (kształt przyjęty wg dokumentacji obiektu sporu; do potwierdzenia w sandboxie). Bez wywołań API.
   */
  async saveDisputeTxns(p: PayRow, list: unknown, reinstated: boolean): Promise<number> {
    let saved = 0;
    for (const raw of (Array.isArray(list) ? list : []).slice(0, 10)) {
      const txn = parseStripeBalanceTxn(raw);
      if (!txn) continue;
      const kind: FeeKind = txn.amount > 0 || (reinstated && txn.amount >= 0) ? 'dispute_reversal' : 'dispute';
      // kwota w walucie wpłaty: znak jak w ruchu salda (pobranie ujemne, zwrot środków dodatni)
      const sign = txn.amount < 0 ? -1 : 1;
      if ((await this.save(p, txn, kind, sign * num(p.amount))) === 'saved') saved += 1;
    }
    return saved;
  }

  /** `POST /admin/payments/:paymentId/refresh-fee` — ponowne doczytanie prowizji wpłaty i jej zwrotów. */
  async refreshFee(paymentId: string): Promise<{ registrationId: string; charge: string; refunds: number }> {
    if (!paymentId || paymentId.length > 60) throw new NotFoundException('Payment not found');
    const p = await this.stripePayment(paymentId);
    if (!p) throw new BadRequestException('Prowizję można doczytać tylko dla wpłaty kartą (Stripe).');
    if (!stripeConfig().ready) throw new BadRequestException('Stripe nie jest skonfigurowany — nie da się doczytać prowizji.');
    try {
      const charge = await this.captureCharge(paymentId);
      const refunds = await this.captureMissingRefunds(p);
      return { registrationId: p.registrationId, charge, refunds };
    } catch (e) {
      this.logger.warn(`Odśwież prowizję (${paymentId}): ${e instanceof StripeError ? `${e.code} — ${e.message}` : 'błąd wewnętrzny'}`);
      throw new BadRequestException('Nie udało się pobrać danych o prowizji ze Stripe. Spróbuj ponownie później.');
    }
  }

  /** Zwroty DONE tej wpłaty bez wiersza prowizji → identyfikatory transakcji salda z listy zwrotów Stripe. */
  private async captureMissingRefunds(p: PayRow): Promise<number> {
    const rows = (await this.db.paymentRefund.findMany({
      where: { paymentId: p.id, status: 'DONE', externalId: { not: null } },
      select: { id: true, externalId: true, amount: true },
    })) as Array<{ id: string; externalId: string | null; amount: unknown }>;
    if (rows.length === 0) return 0;
    const have = new Set(((await this.db.paymentFee.findMany({ where: { paymentId: p.id, kind: 'refund' }, select: { refundId: true } })) as Array<{ refundId: string | null }>).map((f) => f.refundId));
    const missing = rows.filter((r) => !have.has(r.id));
    if (missing.length === 0) return 0;
    const list = await this.stripe.listRefunds(p.externalId as string);
    let saved = 0;
    for (const r of missing) {
      const txnId = list.find((x) => x.id === r.externalId)?.balanceTransaction;
      if (!txnId || !isStripeId(txnId, 'txn')) continue;
      if ((await this.save(p, await this.stripe.retrieveBalanceTransaction(txnId), 'refund', -num(r.amount), r.id)) === 'saved') saved += 1;
    }
    return saved;
  }

  /** Jedno przejście naraz. */
  runSweep(): Promise<{ charges: number; refunds: number }> {
    if (!this.running) {
      this.running = this.doSweep().finally(() => {
        this.running = null;
      });
    }
    return this.running;
  }

  private async doSweep(): Promise<{ charges: number; refunds: number }> {
    const out = { charges: 0, refunds: 0 };
    if (!stripeConfig().ready) return out;
    const payments = (await this.db.payment.findMany({
      where: { provider: 'stripe', status: { in: ['PAID', 'REFUNDED'] }, createdAt: { lt: new Date(Date.now() - SWEEP_MIN_AGE_MS) } },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: { id: true, registrationId: true, provider: true, amount: true, currency: true, status: true, externalId: true, raw: true, createdAt: true },
    })) as PayRow[];
    if (payments.length === 0) return out;
    const fees = (await this.db.paymentFee.findMany({ where: { paymentId: { in: payments.map((p) => p.id) } }, select: { paymentId: true, kind: true } })) as Array<{ paymentId: string; kind: string }>;
    const hasCharge = new Set(fees.filter((f) => f.kind === 'charge').map((f) => f.paymentId));
    let calls = 0;
    for (const p of payments) {
      if (calls >= SWEEP_LIMIT) break;
      try {
        if (!hasCharge.has(p.id)) {
          calls += 1;
          const res = await this.captureCharge(p.id);
          if (res === 'saved') out.charges += 1;
          else if (res === 'pending') await this.alertMissing(p);
        }
        const refunded = await this.captureMissingRefunds(p).catch(() => 0);
        out.refunds += refunded;
      } catch (e) {
        this.logger.warn(`Prowizja Stripe (${p.id}): ${e instanceof StripeError ? e.code : 'błąd wewnętrzny'}`);
        await this.alertMissing(p).catch(() => undefined);
      }
    }
    if (out.charges || out.refunds) this.logger.log(`Prowizje Stripe doczytane: wpłaty ${out.charges}, zwroty ${out.refunds}`);
    return out;
  }

  /** Alert `FEE_MISSING` po 48 h bez prowizji — raz na wpłatę (znacznik `raw.feeAlertAt`). */
  private async alertMissing(p: PayRow): Promise<void> {
    const raw = (p.raw ?? {}) as Record<string, unknown>;
    if (raw.feeAlertAt || Date.now() - p.createdAt.getTime() < FEE_ALERT_AFTER_MS) return;
    await this.db.payment.update({ where: { id: p.id }, data: { raw: { ...raw, feeAlertAt: new Date().toISOString() } } });
    await this.mail
      .sendOnlinePaymentAlert({ reason: 'FEE_MISSING', provider: 'stripe', registrationId: p.registrationId, transactionTitle: p.externalId ?? undefined, paidAmount: num(p.amount), currency: p.currency, testMode: !!raw.testMode })
      .catch((e: Error) => this.logger.error(`Mail do organizatora (FEE_MISSING): ${e.message}`));
  }

  /**
   * `GET /admin/instances/:id/payments-ledger` — księga eventu do kafli „Online — prowizje i netto” i CSV
   * dla księgowości: jeden wiersz = jeden ruch (wpłata, zwrot, spór, korekta), także przelewy, gotówka i Tpay
   * (z pustymi polami prowizji). `totals` per waluta wpłaty i kanał, BEZ sumowania między walutami;
   * wpłaty testowe poza sumami (osobny licznik).
   */
  async ledger(instanceId: string) {
    const inst = (await this.db.eventInstance.findUnique({ where: { id: instanceId }, select: { id: true, title: true } })) as { id: string; title: unknown } | null;
    if (!inst) throw new NotFoundException('Instance not found');
    const eventTitle = titleFor(inst.title, 'pl') || '';
    const payments = (await this.db.payment.findMany({
      where: { status: { in: ['PAID', 'REFUNDED'] }, registration: { instanceId } },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true, registrationId: true, provider: true, method: true, amount: true, currency: true, status: true, externalId: true, raw: true, createdAt: true, updatedAt: true,
        registration: { select: { contact: true, currency: true } },
      },
    })) as Array<PayRow & { method: string; updatedAt: Date; registration: { contact: unknown; currency: string } | null }>;
    const ids = payments.map((p) => p.id);
    const refunds = ids.length
      ? ((await this.db.paymentRefund.findMany({
          where: { paymentId: { in: ids } },
          orderBy: { createdAt: 'asc' },
          select: { id: true, paymentId: true, amount: true, currency: true, status: true, source: true, reason: true, externalId: true, createdBy: true, testMode: true, createdAt: true },
        })) as Array<{ id: string; paymentId: string; amount: unknown; currency: string; status: string; source: string; reason: string | null; externalId: string | null; createdBy: string | null; testMode: boolean; createdAt: Date }>)
      : [];
    const fees = ids.length
      ? ((await this.db.paymentFee.findMany({ where: { paymentId: { in: ids } }, orderBy: { occurredAt: 'asc' } })) as Array<{
          id: string; paymentId: string; refundId: string | null; kind: string; balanceTransactionId: string; chargeCurrency: string; chargeAmount: unknown;
          settlementCurrency: string; gross: unknown; fee: unknown; net: unknown; exchangeRate: unknown; feeDetails: unknown; availableOn: Date | null; testMode: boolean; occurredAt: Date;
        }>)
      : [];

    type Fee = (typeof fees)[number];
    const feePart = (f: Fee | undefined) =>
      f
        ? {
            settlementCurrency: f.settlementCurrency,
            settled: num(f.gross),
            exchangeRate: f.exchangeRate == null ? null : num(f.exchangeRate),
            fee: num(f.fee),
            net: num(f.net),
            feeDetails: (Array.isArray(f.feeDetails) ? f.feeDetails : []).map((d) => ({
              type: String((d as { type?: unknown })?.type ?? ''),
              amount: num((d as { amount?: unknown })?.amount),
              currency: String((d as { currency?: unknown })?.currency ?? ''),
            })),
            availableOn: f.availableOn ? f.availableOn.toISOString() : null,
            balanceTransactionId: f.balanceTransactionId,
          }
        : { settlementCurrency: null, settled: null, exchangeRate: null, fee: null, net: null, feeDetails: [], availableOn: null, balanceTransactionId: null };

    const rows: Array<Record<string, unknown>> = [];
    for (const p of payments) {
      const raw = (p.raw ?? {}) as { title?: unknown; testMode?: unknown; mismatch?: unknown; currencyMismatch?: unknown; dispute?: { status?: unknown } | null; by?: unknown };
      const c = (p.registration?.contact ?? {}) as { firstName?: string; lastName?: string; countryCode?: string; country?: string };
      const online = isOnlineProvider(p.provider);
      const test = !!raw.testMode;
      const mine = refunds.filter((r) => r.paymentId === p.id);
      const inFlight = mine.filter((r) => r.status === 'PENDING' || r.status === 'UNCERTAIN');
      const chargeFee = fees.find((f) => f.paymentId === p.id && f.kind === 'charge');
      const common = {
        channel: online ? p.provider : p.provider === 'bank-import' ? 'bank-import' : p.method === 'CASH' ? 'cash' : p.provider === 'panel' ? (p.method === 'BANK_TRANSFER' ? 'transfer' : 'panel') : p.provider,
        provider: p.provider,
        event: eventTitle,
        registrationId: p.registrationId,
        guest: `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim(),
        country: String(c.countryCode ?? c.country ?? ''),
        currency: String(p.currency || 'PLN').toUpperCase(),
        operatorPaymentId: online ? String(raw.title ?? p.externalId ?? '') || null : null,
        paymentId: p.id,
        test,
      };
      const notes: string[] = [];
      if (raw.mismatch) notes.push('kwota inna niż oczekiwana');
      if (raw.currencyMismatch || (p.registration && String(p.registration.currency || 'PLN').toUpperCase() !== common.currency)) notes.push('waluta inna niż zgłoszenia');
      if (raw.dispute) notes.push(`spór${raw.dispute.status ? ` (${String(raw.dispute.status)})` : ''}`);
      if (p.provider === 'stripe' && !chargeFee) notes.push('prowizja: brak danych');
      if (inFlight.length) notes.push('zwrot w toku / do wyjaśnienia');
      rows.push({
        ...common,
        at: p.createdAt.toISOString(),
        kind: 'payment',
        amount: num(p.amount),
        ...feePart(chargeFee),
        operatorRefundId: null,
        reason: null,
        by: typeof raw.by === 'string' ? raw.by : null,
        feeMissing: p.provider === 'stripe' && !chargeFee,
        notes,
      });
      const done = mine.filter((r) => r.status === 'DONE');
      for (const r of done) {
        rows.push({
          ...common,
          at: r.createdAt.toISOString(),
          kind: 'refund',
          amount: -num(r.amount),
          ...feePart(fees.find((f) => f.refundId === r.id)),
          operatorRefundId: r.externalId,
          reason: r.reason,
          by: r.source === 'stripe-webhook' ? 'panel Stripe' : r.source === 'tpay-notification' ? 'panel Tpay' : r.createdBy,
          feeMissing: false,
          notes: [],
        });
      }
      // Wpłata REFUNDED bez wierszy zwrotu (stary zwrot Tpay sprzed księgi zwrotów) — jeden ruch na całą kwotę.
      if (p.status === 'REFUNDED' && done.length === 0) {
        rows.push({ ...common, at: p.updatedAt.toISOString(), kind: 'refund', amount: -num(p.amount), ...feePart(undefined), operatorRefundId: null, reason: null, by: null, feeMissing: false, notes: [] });
      }
      for (const f of fees.filter((x) => x.paymentId === p.id && x.kind !== 'charge' && x.kind !== 'refund')) {
        rows.push({ ...common, at: f.occurredAt.toISOString(), kind: f.kind, amount: num(f.chargeAmount), ...feePart(f), operatorRefundId: null, reason: null, by: null, feeMissing: false, notes: [] });
      }
    }
    rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));

    // Sumy: per waluta wpłaty + kanał; prowizje i netto per waluta ROZLICZENIA (bez przeliczeń).
    const groups = new Map<string, {
      currency: string; provider: string; gross: number; grossCount: number; refunds: number; refundsCount: number;
      settlement: Map<string, { currency: string; fee: number; net: number }>; missing: number; testCount: number;
    }>();
    for (const r of rows) {
      const key = `${String(r.currency)}|${String(r.channel)}`;
      const g = groups.get(key) ?? { currency: String(r.currency), provider: String(r.channel), gross: 0, grossCount: 0, refunds: 0, refundsCount: 0, settlement: new Map(), missing: 0, testCount: 0 };
      groups.set(key, g);
      if (r.test) {
        if (r.kind === 'payment') g.testCount += 1;
        continue;
      }
      if (r.kind === 'payment') {
        g.gross = round2(g.gross + (r.amount as number));
        g.grossCount += 1;
        if (r.feeMissing) g.missing += 1;
      } else if (r.kind === 'refund') {
        g.refunds = round2(g.refunds + (r.amount as number));
        g.refundsCount += 1;
      }
      if (r.settlementCurrency) {
        const sc = String(r.settlementCurrency);
        const s = g.settlement.get(sc) ?? { currency: sc, fee: 0, net: 0 };
        s.fee = round2(s.fee + ((r.fee as number) ?? 0));
        s.net = round2(s.net + ((r.net as number) ?? 0));
        g.settlement.set(sc, s);
      }
    }
    const order = ['PLN', 'EUR', 'USD'];
    const totals = [...groups.values()]
      .map((g) => ({ ...g, settlement: [...g.settlement.values()] }))
      .sort((a, b) => (order.indexOf(a.currency) - order.indexOf(b.currency)) || a.provider.localeCompare(b.provider));
    return { instanceId, event: eventTitle, generatedAt: new Date().toISOString(), totals, rows };
  }
}
