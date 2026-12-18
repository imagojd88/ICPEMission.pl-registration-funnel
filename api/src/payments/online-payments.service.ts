import {
  BadGatewayException, BadRequestException, ForbiddenException, HttpException, HttpStatus, Injectable, Logger, NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { coded } from '../common/coded-error';
import { NotificationsService } from '../notifications/notifications.service';
import { PaymentPlanService, PaymentSummary, summarize } from '../registrations/payment-plan.service';
import { manageRegistrationLink, mailLang, titleFor } from '../registrations/registrations.service';
import {
  applyChargeback, contactCountry, formatMoney, isOnlineProvider, normalizeCurrency, onlineMinAmount, onlinePayAmount, onlinePayBounds,
  onlineProvidersFor, providerBelowMin, providerSupportsCurrency, refundedOfPayment, toGrosze, warsawDate,
  ONLINE_PROVIDER_CURRENCIES, CURRENCY_CODES, OnlinePayBounds, OnlinePayMode, OnlineProvider, PricingConfig,
} from '../shared';
import { configuredOnlineProviders, tpayConfig } from './tpay-config';
import { paymentsModes } from './payments-config';
import { STRIPE_WEBHOOK_EVENTS, stripeConfig } from './stripe-config';
import { TpayError, TpayService } from './tpay.service';
import { StripeError, StripeService, StripeSession } from './stripe.service';
import { PaymentFeesService } from './payment-fees.service';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** Dlaczego zgłoszenie nie może zapłacić online (null = może). */
export type OnlineUnavailable =
  | 'NOT_CONFIGURED' // tryb mock albo brak kluczy
  | 'EVENT_DISABLED' // event nie ma metody ONLINE
  | 'CURRENCY' // żaden skonfigurowany dostawca nie obsługuje waluty zgłoszenia (Tpay tylko w PLN)
  | 'NOT_ELIGIBLE' // reguła kraj / język nie daje żadnego dostawcy (Tpay tylko dla zgłoszeń z Polski)
  | 'CANCELLED'
  | 'NOTHING_TO_PAY'
  | 'BELOW_PROVIDER_MIN' // pozostała kwota mniejsza niż minimum dostawcy (karta) — prosimy o przelew
  | 'PROVIDER_NOT_AVAILABLE'; // wybrany dostawca nie przysługuje temu zgłoszeniu

/** Wynik próby zaksięgowania sesji Stripe (także wpis `StripeEvent.outcome`; `pending` = jeszcze nieopłacona). */
export type StripeBookOutcome = 'booked' | 'duplicate' | 'ignored' | 'alert' | 'pending';

/** Ważność strony płatności Stripe (dozwolone 30 min – 24 h). */
const STRIPE_SESSION_TTL_MS = 60 * 60_000;
/** Link Stripe używamy ponownie, gdy sesja jest ważna jeszcze co najmniej tyle. */
const STRIPE_REUSE_MARGIN_MS = 10 * 60_000;
/** `pay/refresh`: najwyżej raz na 10 s i 20 razy na dobę na zgłoszenie (licznik w pamięci procesu). */
const REFRESH_MIN_GAP_MS = 10_000;
const REFRESH_MAX_PER_DAY = 20;

/** Świeża, nieopłacona próba na tę samą kwotę jest używana ponownie (ten sam link Tpay). */
const REUSE_WINDOW_MS = 15 * 60_000;
/** Próby starsze niż doba bez wpłaty → EXPIRED. */
const EXPIRE_AFTER_MS = 24 * 60 * 60_000;
/** Limit nowych prób na zgłoszenie na dobę. */
const MAX_ATTEMPTS_PER_DAY = 12;

const round2 = (n: number) => Math.round(n * 100) / 100;
const num = (v: unknown) => {
  const n = typeof v === 'number' ? v : parseFloat(String(v ?? 0).replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
};
const roomIdsOf = (roomsJson: unknown): string[] =>
  (Array.isArray(roomsJson) ? roomsJson : []).map((r) => String((r as { roomId?: unknown })?.roomId ?? '')).filter(Boolean);
/** Kwota w komunikacie dla gościa — w walucie zgłoszenia i języku zgłoszenia. */
const fm = (n: number, currency: unknown, lng: unknown) => formatMoney(n, normalizeCurrency(currency) ?? 'PLN', typeof lng === 'string' && lng ? lng : 'pl');
const OPERATOR: Record<string, string> = { tpay: 'Tpay', stripe: 'Stripe' };

interface AttemptRow {
  id: string;
  registrationId: string;
  provider: string;
  amount: unknown;
  currency: string;
  status: string;
  externalId: string | null;
  paymentId: string | null;
}

interface RegRow {
  id: string;
  status: string;
  locale: string;
  contact: unknown;
  totalPrice: unknown;
  currency: string;
  createdAt: Date;
  roomsJson: unknown;
  editToken: string;
  instance: { title: unknown; paymentMethods?: string[]; pricingConfig?: unknown } | null;
}

/**
 * Płatności online gościa: stan rozliczenia, utworzenie płatności (kwotę ZAWSZE liczy serwer)
 * i księgowanie wpłat z podpisanych powiadomień operatora.
 */
@Injectable()
export class OnlinePaymentsService {
  private readonly logger = new Logger('OnlinePayments');

  constructor(
    private readonly prisma: PrismaService,
    private readonly tpay: TpayService,
    private readonly paymentPlan: PaymentPlanService,
    private readonly mail: NotificationsService,
    private readonly stripe: StripeService,
    private readonly fees: PaymentFeesService,
  ) {}

  /** Prace „po odpowiedzi” (maile, prowizja) — nie wstrzymują odpowiedzi na webhook; `idle()` czeka na nie w testach. */
  private readonly background = new Set<Promise<void>>();
  private readonly refreshLog = new Map<string, { last: number; day: string; count: number }>();

  private detach(label: string, work: () => Promise<void>): void {
    const p = work()
      .catch((e: Error) => this.logger.error(`${label}: ${e?.message ?? 'błąd'}`))
      .finally(() => this.background.delete(p));
    this.background.add(p);
  }

  /** Czeka na zakończenie prac w tle (testy, zamykanie aplikacji). */
  async idle(): Promise<void> {
    while (this.background.size > 0) await Promise.all([...this.background]);
  }

  private get db(): Db {
    return this.prisma as Db;
  }

  /**
   * `GET /payments/config` — publiczne, bez sekretów. W trybie `mock` wszystko puste.
   * `providers` zostaje (stary front); `byCurrency` mówi tylko, co jest SKONFIGUROWANE dla waluty —
   * o tym, co widzi konkretny gość, decyduje `onlineProvidersFor` (kraj!). `minAmount` = minimum techniczne.
   */
  publicConfig(): { providers: string[]; byCurrency: Record<string, string[]>; minAmount: Record<string, Record<string, number>> } {
    const providers = configuredOnlineProviders();
    const byCurrency: Record<string, string[]> = {};
    const minAmount: Record<string, Record<string, number>> = {};
    if (providers.length === 0) return { providers, byCurrency, minAmount };
    for (const cur of CURRENCY_CODES) byCurrency[cur] = providers.filter((p) => isOnlineProvider(p) && providerSupportsCurrency(p, cur));
    for (const p of providers) {
      if (!isOnlineProvider(p)) continue;
      minAmount[p] = {};
      for (const cur of ONLINE_PROVIDER_CURRENCIES[p]) minAmount[p][cur] = onlineMinAmount(p, cur);
    }
    return { providers, byCurrency, minAmount };
  }

  /** Kafel „Płatności online” w Ustawieniach panelu — wyłącznie tak / nie, żadnych wartości kluczy. */
  adminStatus() {
    const cfg = tpayConfig();
    return {
      mode: cfg.mode,
      env: cfg.env,
      ready: cfg.ready,
      missing: cfg.missing,
      keys: {
        clientId: !!cfg.clientId,
        clientSecret: !!cfg.clientSecret,
        merchantId: !!cfg.merchantId,
        securityCode: !!cfg.securityCode,
        apiPublicUrl: !!cfg.apiPublicUrl,
      },
      // Flaga TPAY_ALLOW_TEST_MODE i ostrzeżenie: na produkcji testowe wpłaty potwierdzają zgłoszenia bez pieniędzy.
      allowTestMode: cfg.allowTestMode,
      testModeOnProduction: cfg.mode === 'tpay' && cfg.env === 'production' && cfg.allowTestMode,
      rootCa: this.tpay.rootCaSource(),
      notificationUrl: cfg.notificationUrl || null,
      providers: configuredOnlineProviders(),
      // Tryby z listy PAYMENTS_MODE (pola wyżej opisują Tpay — bez zmian dla starszego panelu).
      modes: paymentsModes(),
      stripe: this.stripeStatus(),
    };
  }

  /** Blok Stripe dla Ustawień: wyłącznie tak / nie i RODZAJ klucza z prefiksu — żadnych wartości. */
  private stripeStatus() {
    const s = stripeConfig();
    return {
      enabled: s.enabled,
      env: s.env,
      ready: s.ready,
      missing: s.missing,
      keys: {
        secretKey: s.missing.indexOf('STRIPE_SECRET_KEY') < 0,
        webhookSecret: s.missing.indexOf('STRIPE_WEBHOOK_SECRET') < 0,
        apiPublicUrl: !!s.apiPublicUrl,
      },
      keyKind: s.keyKind,
      // null = klucza brak albo ma nieznany prefiks (wtedy nie ma czego porównywać)
      keyModeMatches: s.keyMode === null ? null : s.keyModeMatches,
      webhookUrl: s.webhookUrl || null,
      apiVersion: s.apiVersion,
      events: [...STRIPE_WEBHOOK_EVENTS],
      // STRIPE_ENV=test przy włączonym Stripe: testowe wpłaty są księgowane i POTWIERDZAJĄ zgłoszenia.
      testEnvWarning: s.enabled && s.env === 'test',
    };
  }

  private async loadByToken(token: string): Promise<RegRow> {
    if (!token || token.length > 100) throw new NotFoundException('Registration not found');
    const reg = (await this.db.registration.findUnique({
      where: { editToken: token },
      include: { instance: { select: { title: true, paymentMethods: true, pricingConfig: true } } },
    })) as RegRow | null;
    if (!reg) throw new NotFoundException('Registration not found');
    return reg;
  }

  private async summaryOf(reg: RegRow): Promise<PaymentSummary> {
    const paid = (await this.paymentPlan.paidMap({ id: reg.id })).get(reg.id)?.paid ?? 0;
    const cfg = (reg.instance?.pricingConfig ?? null) as PricingConfig | null;
    return summarize(cfg, { totalPrice: reg.totalPrice, createdAt: reg.createdAt, roomIds: roomIdsOf(reg.roomsJson) }, paid);
  }

  /**
   * Czy to zgłoszenie może zapłacić online. Jedyna reguła „kto” to `onlineProviderFor`
   * (kraj zamieszkania → dopiero potem język zgłoszenia) — ta sama co we frontendzie i w mailach.
   */
  private availability(reg: RegRow, summary: PaymentSummary): { reason: OnlineUnavailable | null; providers: OnlineProvider[]; bounds: OnlinePayBounds } {
    const base = onlinePayBounds(summary);
    const no = (reason: OnlineUnavailable) => ({ reason, providers: [] as OnlineProvider[], bounds: base });
    const configured = configuredOnlineProviders();
    if (configured.length === 0) return no('NOT_CONFIGURED');
    if (!(reg.instance?.paymentMethods ?? []).includes('ONLINE')) return no('EVENT_DISABLED');
    const currency = String(reg.currency || 'PLN').toUpperCase();
    // Waluty zgłoszenia nie obsługuje ŻADEN skonfigurowany dostawca (np. sam Tpay, a zgłoszenie w EUR).
    if (!configured.some((p) => isOnlineProvider(p) && providerSupportsCurrency(p, currency))) return no('CURRENCY');
    const eligible = onlineProvidersFor(contactCountry(reg.contact), reg.locale, configured, currency);
    if (eligible.length === 0) return no('NOT_ELIGIBLE');
    if (reg.status === 'CANCELLED') return no('CANCELLED');
    if (!(base.max > 0)) return no('NOTHING_TO_PAY');
    // Pozostała kwota poniżej minimum dostawcy (dotyczy karty) → ten dostawca odpada dla tej wpłaty.
    const providers = eligible.filter((p) => !providerBelowMin(p, currency, base.max));
    if (providers.length === 0) return no('BELOW_PROVIDER_MIN');
    return { reason: null, providers, bounds: this.boundsFor(providers[0], currency, summary) };
  }

  /** Granice kwoty dla dostawcy: jak dotąd, z minimum technicznym dostawcy w walucie zgłoszenia. */
  private boundsFor(provider: OnlineProvider, currency: string, summary: PaymentSummary): OnlinePayBounds {
    return onlinePayBounds(summary, onlineMinAmount(provider, currency));
  }

  /** Porzucone próby (bez wpłaty od ponad doby) → EXPIRED. Gość po prostu płaci ponownie. */
  private async expireStale(registrationId: string) {
    await this.db.onlinePayment.updateMany({
      where: { registrationId, status: { in: ['CREATED', 'PENDING'] }, createdAt: { lt: new Date(Date.now() - EXPIRE_AFTER_MS) } },
      data: { status: 'EXPIRED' },
    });
  }

  /** Nazwa operatora dla komunikatów („Tpay” / „Stripe”). */
  static operatorName(provider: unknown): string {
    return OPERATOR[String(provider)] ?? 'operator płatności';
  }

  /** `GET /registrations/manage/:token/payments` — rozliczenie, granice kwot, wpłaty, ostatnia próba. */
  async overview(token: string) {
    const reg = await this.loadByToken(token);
    await this.expireStale(reg.id).catch(() => undefined);
    const summary = await this.summaryOf(reg);
    const av = this.availability(reg, summary);
    const { reason, bounds } = av;
    const regCurrency = String(reg.currency || 'PLN').toUpperCase();
    const rows = (await this.db.payment.findMany({
      where: { registrationId: reg.id, status: { in: ['PAID', 'REFUNDED'] } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, amount: true, currency: true, status: true, provider: true, method: true, raw: true, createdAt: true, updatedAt: true },
    })) as Array<{ id: string; amount: unknown; currency: string; status: string; provider: string; method: string; raw: unknown; createdAt: Date; updatedAt: Date }>;
    const doneRefunds = (await this.db.paymentRefund.findMany({
      where: { registrationId: reg.id, status: 'DONE' },
      orderBy: { createdAt: 'asc' },
      select: { paymentId: true, amount: true, createdAt: true },
    })) as Array<{ paymentId: string; amount: unknown; createdAt: Date }>;
    const refundsOf = (paymentId: string) =>
      doneRefunds.filter((r) => r.paymentId === paymentId).map((r) => ({ amount: num(r.amount), status: 'DONE', date: warsawDate(r.createdAt) }));
    const last = (await this.db.onlinePayment.findFirst({
      where: { registrationId: reg.id },
      orderBy: { createdAt: 'desc' },
      select: { status: true, amount: true, paidAmount: true, createdAt: true, paidAt: true, provider: true },
    })) as { status: string; amount: unknown; paidAmount: unknown; createdAt: Date; paidAt: Date | null; provider?: string } | null;
    return {
      registrationId: reg.id,
      status: reg.status,
      currency: reg.currency || 'PLN',
      summary,
      bounds,
      // Gość widzi tylko: kwotę, dzień, sposób i stan — bez notatek organizatora i danych nadawcy przelewu.
      payments: rows.map((p) => ({
        id: p.id,
        amount: num(p.amount),
        currency: p.currency,
        status: p.status,
        source: isOnlineProvider(p.provider) ? 'online' : p.method === 'CASH' ? 'cash' : p.method === 'ONLINE' ? 'online' : 'transfer',
        // Operator wpłaty online („Tpay” / „Karta (Stripe)” na stronie gościa); null dla przelewu / gotówki.
        operator: isOnlineProvider(p.provider) ? p.provider : null,
        paidAt: String((p.raw as { paidAt?: unknown } | null)?.paidAt ?? '') || p.createdAt.toISOString().slice(0, 10),
        // Zwroty: łączna zwrócona kwota i lista (dzień + kwota) — bez powodu i bez tego, kto zlecił.
        refunded: refundedOfPayment({ amount: num(p.amount), status: p.status }, refundsOf(p.id)),
        refunds:
          refundsOf(p.id).length > 0
            ? refundsOf(p.id).map((r) => ({ amount: r.amount, date: r.date }))
            : p.status === 'REFUNDED'
              ? [{ amount: num(p.amount), date: warsawDate(p.updatedAt) }]
              : [],
      })),
      lastAttempt: last
        ? { status: last.status, amount: num(last.amount), paidAmount: last.paidAmount == null ? null : num(last.paidAmount), createdAt: last.createdAt.toISOString(), provider: last.provider ?? 'tpay' }
        : null,
      online: {
        available: reason === null,
        // `provider` (pierwszy z listy) zostaje dla starszego frontu; nowy czyta `providers`.
        provider: av.providers[0] ?? null,
        providers: av.providers,
        reason,
        // najmniejsza kwota „Inna kwota” per dostawca (wymagana teraz albo minimum techniczne dostawcy)
        min: Object.fromEntries(av.providers.map((p) => [p, this.boundsFor(p, regCurrency, summary).min])),
      },
    };
  }

  /**
   * `POST /registrations/manage/:token/pay` — tworzy płatność u wybranego dostawcy i zwraca adres przekierowania.
   * `provider` jest opcjonalny (stary front, linki z maili): brak → pierwszy dostępny dla zgłoszenia.
   * Kwota z żądania jest brana pod uwagę wyłącznie w trybie `custom` i zawsze sprawdzana
   * względem granic policzonych na serwerze (od wymaganej teraz do pozostałej). Walutą jest waluta zgłoszenia.
   */
  async pay(
    token: string,
    dto: { mode?: unknown; amount?: unknown; provider?: unknown },
  ): Promise<{ redirectUrl: string; amount: number; currency: string; provider: OnlineProvider }> {
    const reg = await this.loadByToken(token);
    const mode = String(dto?.mode ?? 'due') as OnlinePayMode;
    if (!['due', 'remaining', 'custom'].includes(mode)) throw new BadRequestException('Nieznany tryb płatności.');
    const summary = await this.summaryOf(reg);
    const av = this.availability(reg, summary);
    const currency = String(reg.currency || 'PLN').toUpperCase();
    const wanted = dto?.provider === undefined || dto?.provider === null || dto?.provider === '' ? null : String(dto.provider);
    const reason: OnlineUnavailable | null = av.reason ?? (wanted && !av.providers.includes(wanted as OnlineProvider) ? 'PROVIDER_NOT_AVAILABLE' : null);
    if (reason) {
      const onlyTpay = configuredOnlineProviders().every((p) => p === 'tpay');
      const msg: Record<OnlineUnavailable, string> = {
        NOT_CONFIGURED: 'Płatność online nie jest teraz dostępna.',
        EVENT_DISABLED: 'To wydarzenie nie przyjmuje płatności online.',
        CURRENCY: onlyTpay ? 'Płatność online jest dostępna tylko dla kwot w złotych.' : `Płatność online nie jest dostępna dla kwot w walucie ${currency}. Prosimy o przelew na konto.`,
        NOT_ELIGIBLE: 'Płatność online (Tpay) jest dostępna tylko dla zgłoszeń z Polski. Prosimy o przelew na konto.',
        CANCELLED: 'Zgłoszenie jest anulowane — skontaktuj się z organizatorem.',
        NOTHING_TO_PAY: 'To zgłoszenie jest już opłacone.',
        BELOW_PROVIDER_MIN: 'Tak małą kwotę prosimy wpłacić przelewem.',
        PROVIDER_NOT_AVAILABLE: 'Ten sposób płatności online nie jest dostępny dla tego zgłoszenia. Odśwież stronę i wybierz inny.',
      };
      // `code` — front tłumaczy komunikat na język gościa (apierr.<KOD>); `message` zostaje po polsku.
      if (reason === 'NOT_CONFIGURED') throw coded(new HttpException(msg[reason], HttpStatus.SERVICE_UNAVAILABLE), 'PAY_NOT_CONFIGURED');
      if (reason === 'NOTHING_TO_PAY') throw coded(new BadRequestException(msg[reason]), 'PAY_NOTHING_TO_PAY');
      const unavailableCode = ({
        EVENT_DISABLED: 'PAY_EVENT_DISABLED', CURRENCY: 'PAY_CURRENCY', NOT_ELIGIBLE: 'PAY_NOT_ELIGIBLE', CANCELLED: 'PAY_CANCELLED',
        BELOW_PROVIDER_MIN: 'PAY_BELOW_PROVIDER_MIN', PROVIDER_NOT_AVAILABLE: 'PAY_PROVIDER_NOT_AVAILABLE',
      } as const)[reason];
      throw coded(new ForbiddenException(msg[reason]), unavailableCode, reason === 'CURRENCY' ? { currency } : undefined);
    }
    const provider: OnlineProvider = (wanted as OnlineProvider | null) ?? av.providers[0];
    const bounds = this.boundsFor(provider, currency, summary);
    const picked = onlinePayAmount(mode, dto?.amount, bounds);
    if (!picked.ok) {
      const msg = {
        NOTHING_TO_PAY: 'To zgłoszenie jest już opłacone.',
        INVALID: 'Podaj poprawną kwotę.',
        BELOW_MIN: `Kwota nie może być mniejsza niż ${fm(bounds.min, currency, reg.locale)}.`,
        ABOVE_MAX: `Kwota nie może być większa niż ${fm(bounds.max, currency, reg.locale)} (tyle pozostało do zapłaty).`,
      }[picked.reason];
      const amountCode = ({ NOTHING_TO_PAY: 'PAY_NOTHING_TO_PAY', INVALID: 'PAY_AMOUNT_INVALID', BELOW_MIN: 'PAY_AMOUNT_BELOW_MIN', ABOVE_MAX: 'PAY_AMOUNT_ABOVE_MAX' } as const)[picked.reason];
      throw coded(new BadRequestException(msg), amountCode, { min: fm(bounds.min, currency, reg.locale), max: fm(bounds.max, currency, reg.locale) });
    }
    const amount = picked.amount;
    const contact = (reg.contact ?? {}) as { firstName?: string; lastName?: string; email?: string };
    const email = String(contact.email ?? '').trim();
    if (!email) throw coded(new BadRequestException('Zgłoszenie nie ma adresu e-mail — skontaktuj się z organizatorem.'), 'PAY_NO_EMAIL');

    await this.expireStale(reg.id).catch(() => undefined);

    // Świeża próba na tę samą kwotę (i walutę) u tego samego dostawcy → ten sam link (odświeżenie strony, podwójne kliknięcie).
    const fresh = (await this.db.onlinePayment.findFirst({
      where:
        provider === 'stripe'
          ? { registrationId: reg.id, provider: 'stripe', status: 'PENDING', amount, currency, paymentUrl: { not: null }, expiresAt: { gt: new Date(Date.now() + STRIPE_REUSE_MARGIN_MS) } }
          : { registrationId: reg.id, provider: 'tpay', status: 'PENDING', amount, paymentUrl: { not: null }, createdAt: { gt: new Date(Date.now() - REUSE_WINDOW_MS) } },
      orderBy: { createdAt: 'desc' },
      select: { paymentUrl: true },
    })) as { paymentUrl: string | null } | null;
    if (fresh?.paymentUrl) return { redirectUrl: fresh.paymentUrl, amount, currency, provider };

    // Limit prób na dobę — wspólny dla obu dostawców.
    const recent = (await this.db.onlinePayment.count({
      where: { registrationId: reg.id, createdAt: { gt: new Date(Date.now() - EXPIRE_AFTER_MS) } },
    })) as number;
    if (recent >= MAX_ATTEMPTS_PER_DAY) {
      throw coded(new HttpException('Zbyt wiele prób płatności. Spróbuj ponownie jutro albo skontaktuj się z organizatorem.', HttpStatus.TOO_MANY_REQUESTS), 'PAY_TOO_MANY_ATTEMPTS');
    }

    const crc = `icpe-${randomUUID().replace(/-/g, '')}`;
    const attempt = (await this.db.onlinePayment.create({
      data: { registrationId: reg.id, provider, crc, amount, currency, purpose: mode, status: 'CREATED' },
      select: { id: true },
    })) as { id: string };

    const back = manageRegistrationLink(reg.editToken);
    const eventTitle = titleFor(reg.instance?.title, 'pl') || 'ICPE Mission';
    // Strona płatności Stripe jest w języku zgłoszenia — tytuł eventu i słowo „zgłoszenie” też.
    if (provider === 'stripe') return this.payStripe(reg, attempt.id, crc, amount, currency, email, back, titleFor(reg.instance?.title, reg.locale) || eventTitle);
    try {
      const tx = await this.tpay.createTransaction({
        amount,
        description: `${eventTitle}`.slice(0, 80) + ` — zgłoszenie ${reg.id}`,
        crc,
        payerEmail: email,
        payerName: `${contact.firstName ?? ''} ${contact.lastName ?? ''}`.trim(),
        successUrl: `${back}?pay=return`,
        errorUrl: `${back}?pay=error`,
      });
      await this.db.onlinePayment.update({
        where: { id: attempt.id },
        data: { externalId: tx.transactionId, title: tx.title || null, paymentUrl: tx.paymentUrl, status: 'PENDING' },
      });
      return { redirectUrl: tx.paymentUrl, amount, currency, provider };
    } catch (e) {
      await this.db.onlinePayment.update({ where: { id: attempt.id }, data: { status: 'FAILED' } }).catch(() => undefined);
      // W logu tylko nasz identyfikator próby i ogólny powód (bez danych płatnika i odpowiedzi operatora).
      this.logger.error(`Utworzenie płatności Tpay nieudane (próba ${attempt.id}): ${e instanceof TpayError ? e.message : 'błąd wewnętrzny'}`);
      throw coded(new BadGatewayException('Nie udało się rozpocząć płatności online. Spróbuj ponownie za chwilę.'), 'PAY_START_FAILED');
    }
  }

  /** Sesja Stripe Checkout dla utworzonej próby. Błąd → próba FAILED, ogólny komunikat (bez treści odpowiedzi Stripe). */
  private async payStripe(
    reg: RegRow, attemptId: string, crc: string, amount: number, currency: string, email: string, back: string, eventTitle: string,
  ): Promise<{ redirectUrl: string; amount: number; currency: string; provider: OnlineProvider }> {
    const cfg = stripeConfig();
    const expiresAt = Math.floor((Date.now() + STRIPE_SESSION_TTL_MS) / 1000);
    let session: { id: string; url: string; expiresAt: number | null; livemode: boolean };
    try {
      session = await this.stripe.createCheckoutSession({
        attempt: crc,
        attemptId,
        registrationId: reg.id,
        amountMinor: toGrosze(amount),
        currency,
        productName: `${eventTitle.slice(0, 120)} — ${({ en: 'registration', it: 'iscrizione', ko: '등록', zh: '报名' } as Record<string, string>)[String(reg.locale || 'pl').slice(0, 2).toLowerCase()] ?? 'zgłoszenie'} ${reg.id}`,
        description: `ICPE Mission — ${eventTitle.slice(0, 120)} — ${reg.id}`,
        successUrl: `${back}?pay=return`,
        cancelUrl: `${back}?pay=cancel`,
        email,
        locale: reg.locale,
        expiresAt,
      });
    } catch (e) {
      await this.db.onlinePayment.update({ where: { id: attemptId }, data: { status: 'FAILED' } }).catch(() => undefined);
      // W logu: nasz identyfikator próby, stały kod powodu, ewentualnie kod błędu i nazwa pola (bez treści odpowiedzi).
      this.logger.error(`Utworzenie płatności Stripe nieudane (próba ${attemptId}): ${e instanceof StripeError ? `${e.code} — ${e.message}` : 'błąd wewnętrzny'}`);
      throw coded(new BadGatewayException('Nie udało się rozpocząć płatności kartą. Spróbuj ponownie za chwilę albo wybierz inny sposób płatności.'), 'PAY_CARD_START_FAILED');
    }
    // Klucz innego trybu niż STRIPE_ENV (pomylone klucze) — nie wysyłamy gościa na taką stronę.
    if (session.livemode !== (cfg.env === 'live')) {
      await this.db.onlinePayment.update({ where: { id: attemptId }, data: { status: 'FAILED', externalId: session.id } }).catch(() => undefined);
      this.logger.error(`Stripe: sesja w trybie innym niż STRIPE_ENV (próba ${attemptId}) — sprawdź klucze.`);
      void this.stripe.expireSession(session.id).catch(() => undefined);
      await this.alert({ reason: 'LIVEMODE_MISMATCH', provider: 'stripe', registrationId: reg.id, expectedAmount: amount, currency });
      throw coded(new HttpException('Płatność kartą nie jest teraz dostępna. Wybierz inny sposób płatności albo spróbuj później.', HttpStatus.SERVICE_UNAVAILABLE), 'PAY_CARD_UNAVAILABLE');
    }
    await this.db.onlinePayment.update({
      where: { id: attemptId },
      data: {
        externalId: session.id,
        paymentUrl: session.url,
        expiresAt: new Date((session.expiresAt ?? expiresAt) * 1000),
        testMode: !session.livemode,
        status: 'PENDING',
      },
    });
    return { redirectUrl: session.url, amount, currency, provider: 'stripe' };
  }

  /**
   * `POST /registrations/manage/:token/pay/refresh` — „sprawdź teraz”: serwer SAM czyta ostatnią sesję Stripe
   * tego zgłoszenia i uruchamia tę samą funkcję księgowania co webhook. Z przeglądarki przychodzi tylko token
   * zgłoszenia (żadnego identyfikatora sesji). Limit: raz na 10 s i 20 razy na dobę na zgłoszenie.
   */
  async refresh(token: string): Promise<{ checked: boolean; outcome: StripeBookOutcome | 'expired' | 'throttled' | 'none' | 'error' }> {
    const reg = await this.loadByToken(token);
    const now = Date.now();
    const day = warsawDate();
    const log = this.refreshLog.get(reg.id);
    const count = log && log.day === day ? log.count : 0;
    if ((log && now - log.last < REFRESH_MIN_GAP_MS) || count >= REFRESH_MAX_PER_DAY) return { checked: false, outcome: 'throttled' };
    if (this.refreshLog.size > 5000) this.refreshLog.clear();
    this.refreshLog.set(reg.id, { last: now, day, count: count + 1 });
    if (!stripeConfig().ready) return { checked: false, outcome: 'none' };
    const attempt = (await this.db.onlinePayment.findFirst({
      where: { registrationId: reg.id, provider: 'stripe', status: 'PENDING', externalId: { not: null } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, externalId: true },
    })) as { id: string; externalId: string | null } | null;
    if (!attempt?.externalId) return { checked: false, outcome: 'none' };
    let session: StripeSession;
    try {
      session = await this.stripe.retrieveSession(attempt.externalId);
    } catch (e) {
      this.logger.warn(`pay/refresh: odczyt sesji Stripe nieudany (próba ${attempt.id}): ${e instanceof StripeError ? e.code : 'błąd wewnętrzny'}`);
      return { checked: false, outcome: 'error' };
    }
    if (session.status === 'expired' && session.paymentStatus !== 'paid') {
      await this.expireStripeAttempt(session);
      return { checked: true, outcome: 'expired' };
    }
    return { checked: true, outcome: await this.bookStripeSession(session, 'refresh') };
  }

  /** `checkout.session.expired` (albo odczyt sesji wygasłej): próba CREATED / PENDING → EXPIRED. */
  async expireStripeAttempt(session: StripeSession): Promise<StripeBookOutcome> {
    const crc = session.clientReferenceId ?? session.attempt;
    if (!crc) return 'ignored';
    const res = (await this.db.onlinePayment.updateMany({
      where: { crc, provider: 'stripe', status: { in: ['CREATED', 'PENDING'] } },
      data: { status: 'EXPIRED' },
    })) as { count: number };
    return res.count > 0 ? 'booked' : 'ignored';
  }

  /** `checkout.session.async_payment_failed`: próba → FAILED (bez maila; gość widzi stan na stronie zgłoszenia). */
  async failStripeAttempt(session: StripeSession): Promise<StripeBookOutcome> {
    const crc = session.clientReferenceId ?? session.attempt;
    if (!crc) return 'ignored';
    const res = (await this.db.onlinePayment.updateMany({
      where: { crc, provider: 'stripe', status: { in: ['CREATED', 'PENDING'] } },
      data: { status: 'FAILED' },
    })) as { count: number };
    return res.count > 0 ? 'booked' : 'ignored';
  }

  /**
   * Księgowanie sesji Stripe Checkout — JEDNA funkcja dla webhooka (`checkout.session.completed`,
   * `checkout.session.async_payment_succeeded`) i dla `pay/refresh`. Źródło prawdy: sesja z `payment_status = paid`.
   * Idempotentne: „zajęcie” próby w tej samej transakcji co `payment.create` (wynik 0 = już zaksięgowane).
   * Błąd bazy rzuca wyjątek (webhook → HTTP 500, Stripe ponowi).
   */
  async bookStripeSession(session: StripeSession, source: 'webhook' | 'refresh', eventId?: string): Promise<StripeBookOutcome> {
    const crc = session.clientReferenceId ?? session.attempt;
    // Brak naszych metadanych → to nie nasza płatność (konto Stripe może obsługiwać coś jeszcze): bez alertu.
    if (!crc || !/^icpe-[0-9a-f]{32}$/.test(crc)) return 'ignored';
    const testMode = !session.livemode;
    const attempt = (await this.db.onlinePayment.findUnique({ where: { crc } })) as AttemptRow | null;
    const paidGuess = session.amountTotal != null ? session.amountTotal / 100 : undefined;
    if (!attempt) {
      this.logger.warn(`Stripe: sesja z naszym identyfikatorem próby, której nie ma w systemie (${session.id}) — nie księgujemy.`);
      await this.alert({ reason: 'UNKNOWN_ATTEMPT', provider: 'stripe', transactionTitle: session.paymentIntent ?? session.id, paidAmount: paidGuess, currency: session.currency ?? undefined, testMode });
      return 'alert';
    }
    const base = { provider: 'stripe', registrationId: attempt.registrationId, transactionTitle: session.paymentIntent ?? session.id, expectedAmount: num(attempt.amount), testMode };
    // Sesja musi być tą, którą utworzyliśmy dla tej próby (pusty `externalId` = zapis po utworzeniu sesji się nie udał).
    if (attempt.provider !== 'stripe' || (attempt.externalId && attempt.externalId !== session.id)) {
      this.logger.warn(`Stripe: sesja ${session.id} nie pasuje do próby ${attempt.id} — nie księgujemy.`);
      await this.alert({ reason: 'SESSION_MISMATCH', ...base, paidAmount: paidGuess, currency: session.currency ?? attempt.currency });
      return 'alert';
    }
    if (session.livemode !== (stripeConfig().env === 'live')) {
      this.logger.error(`Stripe: sesja w trybie innym niż STRIPE_ENV (próba ${attempt.id}) — nie księgujemy.`);
      await this.alert({ reason: 'LIVEMODE_MISMATCH', ...base, currency: attempt.currency });
      return 'alert';
    }
    if (session.paymentStatus === 'no_payment_required') {
      await this.alert({ reason: 'BAD_AMOUNT', ...base, currency: attempt.currency });
      return 'alert';
    }
    // `unpaid` (metoda z opóźnionym potwierdzeniem) → czekamy na `async_payment_succeeded`.
    if (session.paymentStatus !== 'paid') return 'pending';
    if (attempt.paymentId || attempt.status === 'PAID' || attempt.status === 'REFUNDED') return 'duplicate';

    const attemptCurrency = String(attempt.currency || 'PLN').toUpperCase();
    if (!session.currency || session.currency !== attemptCurrency) {
      await this.alert({ reason: 'CURRENCY', ...base, paidAmount: paidGuess, currency: session.currency ?? attemptCurrency });
      return 'alert';
    }
    const paidMinor = session.amountTotal ?? 0;
    if (!(paidMinor > 0) || !session.paymentIntent) {
      await this.alert({ reason: 'BAD_AMOUNT', ...base, currency: attemptCurrency });
      return 'alert';
    }
    const paid = round2(paidMinor / 100);
    const expected = round2(num(attempt.amount));
    const mismatch = paidMinor !== toGrosze(expected);
    const pi = session.paymentIntent;

    // Waluta wpłaty ≠ BIEŻĄCA waluta zgłoszenia (ktoś zmienił walutę po utworzeniu sesji): księgujemy
    // (pieniądze pobrano), ale ze znacznikiem — `paidMap` nie wlicza takiej wpłaty do „Wpłacono”.
    const regNow = (await this.db.registration.findUnique({ where: { id: attempt.registrationId }, select: { currency: true } })) as { currency: string } | null;
    const currencyMismatch = !!regNow && String(regNow.currency || 'PLN').toUpperCase() !== attemptCurrency;

    const booked = (await this.prisma.$transaction(async (txc: unknown) => {
      const tx = txc as Db;
      const claim = (await tx.onlinePayment.updateMany({
        where: { id: attempt.id, status: { notIn: ['PAID', 'REFUNDED'] }, paymentId: null },
        data: {
          status: 'PAID',
          paidAmount: paid,
          paidAt: new Date(),
          testMode,
          title: pi,
          ...(attempt.externalId ? {} : { externalId: session.id }),
          // wyłącznie identyfikatory, kwoty, waluta i statusy — bez e-maila i danych karty
          raw: { sessionId: session.id, paymentIntent: pi, amount_total: paidMinor, currency: session.currency, payment_status: session.paymentStatus, eventId: eventId ?? null, source },
        },
      })) as { count: number };
      if (claim.count === 0) return null;
      const payment = (await tx.payment.create({
        data: {
          registrationId: attempt.registrationId,
          provider: 'stripe',
          method: 'ONLINE',
          amount: paid,
          currency: attemptCurrency,
          status: 'PAID',
          externalId: pi,
          raw: {
            paidAt: warsawDate(),
            title: pi,
            sessionId: session.id,
            onlinePaymentId: attempt.id,
            expected,
            ...(mismatch ? { mismatch: true } : {}),
            ...(testMode ? { testMode: true } : {}),
            ...(currencyMismatch ? { currencyMismatch: true } : {}),
          },
        },
        select: { id: true },
      })) as { id: string };
      await tx.onlinePayment.update({ where: { id: attempt.id }, data: { paymentId: payment.id } });
      return payment.id;
    })) as string | null;

    if (!booked) return 'duplicate'; // webhook i `pay/refresh` równocześnie — nadal jedna wpłata

    this.logger.log(`Wpłata Stripe zaksięgowana (próba ${attempt.id}, zgłoszenie ${attempt.registrationId}, źródło: ${source})${testMode ? ' — TRANSAKCJA TESTOWA' : ''}${mismatch ? ' — kwota różna od oczekiwanej' : ''}${currencyMismatch ? ' — waluta inna niż zgłoszenia' : ''}`);
    // Wszystko poniżej jest „po zaksięgowaniu”: błąd maila czy statusu nie cofa księgowania.
    try {
      await this.paymentPlan.syncStatus(attempt.registrationId);
    } catch (e) {
      this.logger.error(`syncStatus po wpłacie Stripe (${attempt.registrationId}): ${(e as Error).message}`);
    }
    // Maile i pierwsza próba doczytania prowizji — w tle (Checkout czeka na naszą odpowiedź, zanim odeśle gościa).
    this.detach(`Powiadomienia po wpłacie Stripe (${attempt.registrationId})`, async () => {
      if (currencyMismatch) await this.alert({ reason: 'CURRENCY_CHANGED', ...base, paidAmount: paid, currency: attemptCurrency });
      await this.afterBooked(attempt.registrationId, { paid, expected, mismatch, trId: pi, testMode, provider: 'stripe', currency: attemptCurrency });
    });
    this.detach(`Prowizja Stripe (${booked})`, async () => {
      await this.fees.captureCharge(booked);
    });
    return 'booked';
  }

  /**
   * Powiadomienie Tpay. Zwraca `true`, gdy mamy odpowiedzieć `TRUE` (zaksięgowane, już zaksięgowane
   * albo świadomie pominięte); `false` = weryfikacja nie przeszła → HTTP 400 `FALSE`, bez zmian w bazie.
   * Błąd bazy rzuca wyjątek (HTTP 500) — Tpay ponowi powiadomienie.
   */
  async handleTpayNotification(rawBody: Buffer | undefined, jws: string | undefined): Promise<boolean> {
    const v = await this.tpay.verifyNotification(rawBody, jws);
    if (!v.ok) {
      // Tylko kod powodu — bez ciała, podpisu i pól powiadomienia.
      this.logger.warn(`Powiadomienie Tpay odrzucone: ${v.reason}`);
      return false;
    }
    const f = v.fields;
    const crc = String(f.tr_crc ?? '');
    const trId = String(f.tr_id ?? '').slice(0, 190);
    const status = String(f.tr_status ?? '').trim().toLowerCase();
    const attempt = crc
      ? ((await this.db.onlinePayment.findUnique({ where: { crc } })) as
          | { id: string; registrationId: string; amount: unknown; status: string; paymentId: string | null }
          | null)
      : null;

    if (!attempt) {
      this.logger.warn(`Powiadomienie Tpay o nieznanej transakcji (${trId || 'bez tytułu'}) — nie księgujemy.`);
      await this.alert({ reason: 'UNKNOWN_CRC', transactionTitle: trId, paidAmount: num(f.tr_paid), currency: f.tr_currency || 'PLN', testMode: v.testMode });
      return true;
    }

    if (status === 'chargeback') return this.bookRefund(attempt, trId, v.testMode);

    if (status !== 'true' && status !== 'paid') {
      this.logger.warn(`Powiadomienie Tpay ze statusem innym niż opłacone (próba ${attempt.id}) — pomijamy.`);
      return true;
    }

    const currency = String(f.tr_currency ?? '').trim().toUpperCase();
    if (currency && currency !== 'PLN' && currency !== '985') {
      await this.alert({ reason: 'CURRENCY', registrationId: attempt.registrationId, transactionTitle: trId, paidAmount: num(f.tr_paid), currency, expectedAmount: num(attempt.amount), testMode: v.testMode });
      return true;
    }

    const paid = round2(num(f.tr_paid ?? f.tr_amount));
    if (!(paid > 0)) {
      await this.alert({ reason: 'BAD_AMOUNT', registrationId: attempt.registrationId, transactionTitle: trId, expectedAmount: num(attempt.amount), testMode: v.testMode });
      return true;
    }
    const expected = round2(num(attempt.amount));
    const mismatch = Math.abs(paid - expected) > 0.005;

    // Księgowanie idempotentne, w jednej transakcji bazy: najpierw „zajęcie” próby
    // (wynik 0 = już zaksięgowana albo zwrócona → nic nie robimy), potem wpłata.
    const booked = (await this.prisma.$transaction(async (txc: unknown) => {
      const tx = txc as Db;
      const claim = (await tx.onlinePayment.updateMany({
        where: { id: attempt.id, status: { notIn: ['PAID', 'REFUNDED'] }, paymentId: null },
        data: {
          status: 'PAID',
          paidAmount: paid,
          paidAt: new Date(),
          testMode: v.testMode,
          ...(trId ? { title: trId } : {}),
          // bez e-maila płatnika i bez md5sum
          raw: { tr_id: trId, tr_date: f.tr_date ?? null, tr_amount: f.tr_amount ?? null, tr_paid: f.tr_paid ?? null, tr_status: f.tr_status ?? null, tr_error: f.tr_error ?? null, test_mode: f.test_mode ?? null },
        },
      })) as { count: number };
      if (claim.count === 0) return null;
      const payment = (await tx.payment.create({
        data: {
          registrationId: attempt.registrationId,
          provider: 'tpay',
          method: 'ONLINE',
          amount: paid,
          currency: 'PLN',
          status: 'PAID',
          externalId: trId || null,
          raw: {
            paidAt: warsawDate(),
            title: trId || null,
            onlinePaymentId: attempt.id,
            expected,
            ...(mismatch ? { mismatch: true } : {}),
            ...(v.testMode ? { testMode: true } : {}),
            ...(f.tr_date ? { trDate: f.tr_date } : {}),
          },
        },
        select: { id: true },
      })) as { id: string };
      await tx.onlinePayment.update({ where: { id: attempt.id }, data: { paymentId: payment.id } });
      return payment.id;
    })) as string | null;

    if (!booked) return true; // ponowione powiadomienie — nadal jedna wpłata

    this.logger.log(`Wpłata Tpay zaksięgowana (próba ${attempt.id}, zgłoszenie ${attempt.registrationId})${v.testMode ? ' — TRANSAKCJA TESTOWA' : ''}${mismatch ? ' — kwota różna od oczekiwanej' : ''}`);
    // Wszystko poniżej jest „po zaksięgowaniu”: błąd maila czy statusu nie może cofnąć odpowiedzi TRUE.
    try {
      await this.paymentPlan.syncStatus(attempt.registrationId);
    } catch (e) {
      this.logger.error(`syncStatus po wpłacie Tpay (${attempt.registrationId}): ${(e as Error).message}`);
    }
    await this.afterBooked(attempt.registrationId, { paid, expected, mismatch, trId, testMode: v.testMode }).catch((e: Error) =>
      this.logger.error(`Powiadomienia po wpłacie Tpay (${attempt.registrationId}): ${e.message}`),
    );
    return true;
  }

  /** Zwrot pełny (`tr_status=chargeback`): wpłata → REFUNDED, mail do organizatora, status zgłoszenia bez zmian. */
  private async bookRefund(attempt: { id: string; registrationId: string; amount: unknown; paymentId: string | null }, trId: string, testMode: boolean): Promise<boolean> {
    const changed = (await this.prisma.$transaction(async (txc: unknown) => {
      const tx = txc as Db;
      const claim = (await tx.onlinePayment.updateMany({ where: { id: attempt.id, status: { not: 'REFUNDED' } }, data: { status: 'REFUNDED' } })) as { count: number };
      if (claim.count === 0) return null;
      if (!attempt.paymentId) return 'UNMATCHED';
      const pay = (await tx.payment.findUnique({ where: { id: attempt.paymentId }, select: { amount: true, status: true } })) as { amount: unknown; status: string } | null;
      if (!pay) return 'UNMATCHED';
      // Wpłata zwrócona już w całości z panelu (REFUNDED) → nic nie zmieniamy i nie pomniejszamy drugi raz.
      if (pay.status === 'REFUNDED') return null;
      const upd = (await tx.payment.updateMany({ where: { id: attempt.paymentId, status: 'PAID' }, data: { status: 'REFUNDED' } })) as { count: number };
      if (upd.count === 0) return 'UNMATCHED';
      // Księga zwrotów: zwroty z panelu w toku / do wyjaśnienia uznajemy za wykonane (Tpay potwierdził zwrot
      // całości), a brakującą resztę dopisujemy jednym wierszem — suma zwrotów = kwota wpłaty.
      const rows = ((await tx.paymentRefund.findMany({ where: { paymentId: attempt.paymentId }, select: { amount: true, status: true } })) as Array<{ amount: unknown; status: string }>)
        .map((r) => ({ amount: num(r.amount), status: r.status }));
      const cb = applyChargeback({ amount: num(pay.amount), status: 'PAID' }, rows);
      await tx.paymentRefund.updateMany({ where: { paymentId: attempt.paymentId, status: { in: ['PENDING', 'UNCERTAIN'] } }, data: { status: 'DONE', lockKey: null } });
      if (cb.residual > 0) {
        await tx.paymentRefund.create({
          data: {
            paymentId: attempt.paymentId,
            registrationId: attempt.registrationId,
            amount: cb.residual,
            currency: 'PLN',
            status: 'DONE',
            source: 'tpay-notification',
            createdBy: 'tpay',
            testMode,
            raw: { tr_id: trId || null, tr_status: 'chargeback' },
          },
        });
      }
      return 'REFUNDED';
    })) as 'REFUNDED' | 'UNMATCHED' | null;
    if (!changed) return true; // ponowione powiadomienie o zwrocie
    this.logger.log(`Zwrot Tpay odnotowany (próba ${attempt.id}, zgłoszenie ${attempt.registrationId})`);
    const ctx = await this.alertContext(attempt.registrationId);
    await this.alert({
      reason: changed === 'REFUNDED' ? 'REFUND' : 'REFUND_UNMATCHED',
      registrationId: attempt.registrationId,
      transactionTitle: trId,
      expectedAmount: num(attempt.amount),
      currency: 'PLN',
      testMode,
      ...ctx,
    });
    return true;
  }

  private async alertContext(registrationId: string): Promise<{ eventTitle?: string; guestName?: string }> {
    const reg = (await this.db.registration
      .findUnique({ where: { id: registrationId }, select: { contact: true, instance: { select: { title: true } } } })
      .catch(() => null)) as { contact: unknown; instance: { title: unknown } | null } | null;
    if (!reg) return {};
    const c = (reg.contact ?? {}) as { firstName?: string; lastName?: string };
    return { eventTitle: titleFor(reg.instance?.title, 'pl') || undefined, guestName: `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim() || undefined };
  }

  private async alert(opts: Parameters<NotificationsService['sendOnlinePaymentAlert']>[0]): Promise<void> {
    await this.mail.sendOnlinePaymentAlert(opts).catch((e: Error) => this.logger.error(`Mail do organizatora (${opts.reason}): ${e.message}`));
  }

  /** Mail „Otrzymaliśmy wpłatę” do gościa + powiadomienia organizatora o przypadkach brzegowych. */
  private async afterBooked(registrationId: string, p: { paid: number; expected: number; mismatch: boolean; trId: string; testMode: boolean; provider?: string; currency?: string }) {
    const reg = (await this.db.registration.findUnique({
      where: { id: registrationId },
      include: { instance: { select: { title: true, paymentMethods: true, pricingConfig: true } } },
    })) as RegRow | null;
    if (!reg) return;
    const summary = await this.summaryOf(reg);
    const c = (reg.contact ?? {}) as { firstName?: string; lastName?: string; email?: string };
    const base = {
      registrationId,
      eventTitle: titleFor(reg.instance?.title, 'pl') || undefined,
      guestName: `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim() || undefined,
      transactionTitle: p.trId,
      paidAmount: p.paid,
      expectedAmount: p.expected,
      currency: p.currency ?? 'PLN',
      testMode: p.testMode,
      ...(p.provider ? { provider: p.provider } : {}),
    };
    if (p.mismatch) await this.alert({ reason: 'AMOUNT_MISMATCH', ...base });
    if (reg.status === 'CANCELLED') await this.alert({ reason: 'CANCELLED_REGISTRATION', ...base });
    else if (summary.paid > summary.total + 0.005) await this.alert({ reason: 'OVERPAID', ...base });
    const email = String(c.email ?? '').trim();
    if (email) {
      await this.mail.sendPaymentReceived({
        to: email,
        locale: reg.locale,
        registrationId,
        eventTitle: titleFor(reg.instance?.title, mailLang(reg.locale)) || undefined,
        amount: p.paid,
        paid: summary.paid,
        total: summary.total,
        remaining: summary.remaining,
        currency: reg.currency || 'PLN',
        nextDue: summary.nextDue ? { amount: summary.nextDue.amount, dueDate: summary.nextDue.dueDate } : null,
        transactionTitle: p.trId || undefined,
        manageLink: manageRegistrationLink(reg.editToken),
      });
    }
  }
}
