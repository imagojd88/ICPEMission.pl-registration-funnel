import { Injectable } from '@nestjs/common';
import { STRIPE_API_BASE, stripeConfig } from './stripe-config';

/**
 * Błąd komunikacji ze Stripe — komunikat bez sekretów i BEZ treści odpowiedzi.
 * `code` to nasz stały kod powodu; `stripeCode` / `param` to wyłącznie identyfikatory z odpowiedzi
 * (kod błędu i nazwa pola), przepuszczone przez wąski filtr znaków — nigdy komunikat ani dane.
 */
export class StripeError extends Error {
  constructor(
    message: string,
    readonly code: 'not_configured' | 'timeout' | 'network' | 'auth' | 'rate_limited' | 'rejected' | 'server' | 'bad_response' | 'bad_input',
    readonly httpStatus: number | null = null,
    readonly stripeCode: string | null = null,
    readonly param: string | null = null,
  ) {
    super(message);
  }
}

/** Sesja Checkout — tylko pola, których używamy (bez e-maila, danych płatnika i danych karty). */
export interface StripeSession {
  id: string;
  url: string | null;
  /** open | complete | expired */
  status: string | null;
  /** paid | unpaid | no_payment_required */
  paymentStatus: string | null;
  /** kwota w najmniejszej jednostce waluty */
  amountTotal: number | null;
  /** waluta WIELKIMI literami */
  currency: string | null;
  expiresAt: number | null;
  livemode: boolean;
  clientReferenceId: string | null;
  /** metadata.icpe_attempt */
  attempt: string | null;
  /** metadata.icpe_registration */
  registration: string | null;
  paymentIntent: string | null;
}

/** Transakcja salda (txn_…): prowizja, netto, kurs. Kwoty w najmniejszej jednostce waluty SALDA. */
export interface StripeBalanceTxn {
  id: string;
  amount: number;
  fee: number;
  net: number;
  currency: string;
  exchangeRate: number | null;
  feeDetails: Array<{ amount: number; currency: string; type: string; description: string | null }>;
  availableOn: number | null;
  created: number | null;
  reportingCategory: string | null;
  type: string | null;
}

export interface StripeRefund {
  id: string;
  amount: number;
  currency: string | null;
  /** pending | requires_action | succeeded | failed | canceled */
  status: string | null;
  paymentIntent: string | null;
  charge: string | null;
  /** metadata.icpe_refund — id naszego wiersza PaymentRefund */
  icpeRefund: string | null;
  balanceTransaction: string | null;
  failureReason: string | null;
  created: number | null;
}

/**
 * Wynik zlecenia zwrotu — ten sam kształt co `TpayRefundResult`, żeby `RefundsService` miał jedną ścieżkę:
 *  - `ok`        — Stripe przyjął zwrot (`status`: succeeded / pending / …);
 *  - `rejected`  — Stripe na pewno NIE wykonał zwrotu (odmowa 4xx albo żądanie nie wyszło);
 *  - `uncertain` — nie wiadomo (przekroczony czas, zerwane połączenie, 5xx): zwrot MÓGŁ zostać wykonany.
 */
export type StripeRefundResult =
  | { outcome: 'ok'; status: string | null; refundId: string | null; httpStatus: number; balanceTransaction: string | null }
  | { outcome: 'rejected'; codes: string[]; httpStatus: number | null }
  | { outcome: 'uncertain'; why: string; httpStatus: number | null };

const HTTP_TIMEOUT_MS = 15_000;
const RETRY_429_MS = 600;

const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
const int = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null);
/** Identyfikatory Stripe (`cs_…`, `pi_…`, `re_…`, `txn_…`, `ch_…`): litery, cyfry, podkreślenie. */
export const isStripeId = (v: unknown, prefix: string): v is string =>
  typeof v === 'string' && v.length <= 255 && new RegExp(`^${prefix}_[A-Za-z0-9_]+$`).test(v);
const idOf = (v: unknown): string | null => (typeof v === 'string' ? v : v && typeof v === 'object' ? str((v as { id?: unknown }).id) : null);
const codeOf = (v: unknown): string | null => (typeof v === 'string' && /^[A-Za-z0-9_.\[\]-]{1,80}$/.test(v) ? v : null);
const meta = (o: unknown, key: string): string | null => {
  const m = (o as { metadata?: unknown } | null)?.metadata;
  return m && typeof m === 'object' ? str((m as Record<string, unknown>)[key]) : null;
};

/** Obiekt sesji (z API albo z `data.object` zdarzenia) → nasze pola. `null`, gdy to nie sesja. */
export function parseStripeSession(o: unknown): StripeSession | null {
  if (!o || typeof o !== 'object') return null;
  const s = o as Record<string, unknown>;
  if (!isStripeId(s.id, 'cs')) return null;
  return {
    id: s.id,
    url: str(s.url),
    status: str(s.status),
    paymentStatus: str(s.payment_status),
    amountTotal: int(s.amount_total),
    currency: str(s.currency)?.toUpperCase() ?? null,
    expiresAt: int(s.expires_at),
    livemode: s.livemode === true,
    clientReferenceId: str(s.client_reference_id),
    attempt: meta(s, 'icpe_attempt'),
    registration: meta(s, 'icpe_registration'),
    paymentIntent: idOf(s.payment_intent),
  };
}

export function parseStripeBalanceTxn(o: unknown): StripeBalanceTxn | null {
  if (!o || typeof o !== 'object') return null;
  const b = o as Record<string, unknown>;
  if (!isStripeId(b.id, 'txn')) return null;
  const amount = int(b.amount);
  const fee = int(b.fee);
  const net = int(b.net);
  const currency = str(b.currency)?.toUpperCase() ?? null;
  if (amount === null || fee === null || net === null || !currency) return null;
  const details = (Array.isArray(b.fee_details) ? b.fee_details : [])
    .slice(0, 12)
    .map((d) => d as Record<string, unknown>)
    .map((d) => ({
      amount: int(d?.amount) ?? 0,
      currency: (str(d?.currency) ?? currency).toUpperCase().slice(0, 8),
      type: (str(d?.type) ?? '').slice(0, 60),
      description: str(d?.description)?.slice(0, 160) ?? null,
    }));
  return {
    id: b.id,
    amount,
    fee,
    net,
    currency,
    exchangeRate: typeof b.exchange_rate === 'number' && Number.isFinite(b.exchange_rate) && b.exchange_rate > 0 ? b.exchange_rate : null,
    feeDetails: details,
    availableOn: int(b.available_on),
    created: int(b.created),
    reportingCategory: str(b.reporting_category)?.slice(0, 60) ?? null,
    type: str(b.type)?.slice(0, 60) ?? null,
  };
}

export function parseStripeRefund(o: unknown): StripeRefund | null {
  if (!o || typeof o !== 'object') return null;
  const r = o as Record<string, unknown>;
  if (!isStripeId(r.id, 're')) return null;
  return {
    id: r.id,
    amount: int(r.amount) ?? 0,
    currency: str(r.currency)?.toUpperCase() ?? null,
    status: str(r.status),
    paymentIntent: idOf(r.payment_intent),
    charge: idOf(r.charge),
    icpeRefund: meta(r, 'icpe_refund'),
    balanceTransaction: idOf(r.balance_transaction),
    failureReason: codeOf(r.failure_reason),
    created: int(r.created),
  };
}

/** `a[b][0][c]=…` — kodowanie pól formularza API v1. */
function form(fields: Array<[string, string | number | boolean | null | undefined]>): string {
  const p = new URLSearchParams();
  for (const [k, v] of fields) if (v !== null && v !== undefined && v !== '') p.append(k, String(v));
  return p.toString();
}

export interface CreateCheckoutSessionInput {
  /** nasz identyfikator próby (`OnlinePayment.crc`) → client_reference_id + metadane */
  attempt: string;
  /** id wiersza próby → klucz idempotencji */
  attemptId: string;
  registrationId: string;
  /** kwota w najmniejszej jednostce waluty (grosze / centy) */
  amountMinor: number;
  /** PLN | EUR | USD */
  currency: string;
  /** widoczne na stronie Stripe; bez danych osobowych */
  productName: string;
  /** widoczne w panelu Stripe */
  description: string;
  successUrl: string;
  cancelUrl: string;
  email: string;
  /** pl | en | it | ko | zh (inne → pomijane: język przeglądarki) */
  locale?: string;
  /** epoka w sekundach */
  expiresAt: number;
}

const CHECKOUT_LOCALES = ['pl', 'en', 'it', 'ko', 'zh'];

/**
 * Klient Stripe (Checkout z przekierowaniem): wbudowany `fetch`, bez bibliotek, bez własnych zależności Nest
 * (konfiguracja z `process.env`) — dzięki temu może go użyć także czysty helper wygaszania prób.
 * NIE loguje niczego: sekretów, ciała żądań i odpowiedzi, danych płatnika. Błędy = `StripeError` ze stałym kodem.
 */
@Injectable()
export class StripeService {
  private async http(method: 'GET' | 'POST', path: string, opts: { body?: string; idempotencyKey?: string } = {}): Promise<Response> {
    const cfg = stripeConfig();
    if (!cfg.ready) throw new StripeError('Stripe nie jest skonfigurowany', 'not_configured');
    const headers: Record<string, string> = {
      Authorization: `Basic ${Buffer.from(`${cfg.secretKey}:`, 'utf8').toString('base64')}`,
      Accept: 'application/json',
      'Stripe-Version': cfg.apiVersion,
    };
    if (method === 'POST') headers['Content-Type'] = 'application/x-www-form-urlencoded';
    if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey.slice(0, 255);
    const once = async (): Promise<Response> => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), HTTP_TIMEOUT_MS);
      try {
        return await fetch(`${STRIPE_API_BASE}${path}`, { method, headers, body: method === 'POST' ? opts.body ?? '' : undefined, signal: ctrl.signal, redirect: 'error' });
      } catch (e) {
        const timeout = (e as Error)?.name === 'AbortError';
        throw new StripeError(timeout ? 'przekroczony czas odpowiedzi' : 'błąd połączenia', timeout ? 'timeout' : 'network');
      } finally {
        clearTimeout(timer);
      }
    };
    let res = await once();
    // 429: jedno ponowienie po krótkiej przerwie — WYŁĄCZNIE dla GET (POST nie ponawiamy nigdy).
    if (res.status === 429 && method === 'GET') {
      await new Promise((r) => setTimeout(r, RETRY_429_MS));
      res = await once();
    }
    return res;
  }

  /** Odpowiedź → JSON albo `StripeError` (kod błędu i nazwa pola z odpowiedzi; bez komunikatu Stripe). */
  private async json(res: Response): Promise<Record<string, unknown>> {
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.status >= 200 && res.status < 300) {
      if (!body || typeof body !== 'object') throw new StripeError('nieczytelna odpowiedź', 'bad_response', res.status);
      return body;
    }
    const err = (body?.error ?? null) as { code?: unknown; type?: unknown; param?: unknown; decline_code?: unknown } | null;
    const stripeCode = codeOf(err?.code) ?? codeOf(err?.decline_code) ?? codeOf(err?.type);
    const param = codeOf(err?.param);
    if (res.status === 401 || res.status === 403) throw new StripeError(`odmowa autoryzacji (HTTP ${res.status})`, 'auth', res.status, stripeCode, param);
    if (res.status === 429) throw new StripeError('limit żądań', 'rate_limited', res.status, stripeCode, param);
    if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 409) {
      throw new StripeError(`żądanie odrzucone (HTTP ${res.status}${stripeCode ? `, ${stripeCode}` : ''}${param ? `, pole ${param}` : ''})`, 'rejected', res.status, stripeCode, param);
    }
    throw new StripeError(`odpowiedź HTTP ${res.status}`, 'server', res.status, stripeCode, param);
  }

  /** Przekierowujemy wyłącznie na `https://checkout.stripe.com/…` — odpowiedź API nie może stać się otwartym przekierowaniem. */
  static isCheckoutUrl(url: unknown): url is string {
    if (typeof url !== 'string') return false;
    try {
      const u = new URL(url);
      return u.protocol === 'https:' && !u.username && !u.password && u.hostname === 'checkout.stripe.com';
    } catch {
      return false;
    }
  }

  /** `POST /v1/checkout/sessions` — strona płatności u Stripe. Klucz idempotencji per próba. */
  async createCheckoutSession(input: CreateCheckoutSessionInput): Promise<{ id: string; url: string; expiresAt: number | null; livemode: boolean }> {
    const cfg = stripeConfig();
    if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0) throw new StripeError('niepoprawna kwota', 'bad_input');
    const currency = input.currency.toLowerCase();
    if (!['pln', 'eur', 'usd'].includes(currency)) throw new StripeError('nieobsługiwana waluta', 'bad_input');
    const lang = String(input.locale ?? '').trim().toLowerCase().split(/[-_]/)[0];
    const body = form([
      ['mode', 'payment'],
      ['line_items[0][quantity]', 1],
      ['line_items[0][price_data][currency]', currency],
      ['line_items[0][price_data][unit_amount]', input.amountMinor],
      ['line_items[0][price_data][product_data][name]', input.productName.slice(0, 250)],
      ['success_url', input.successUrl],
      ['cancel_url', input.cancelUrl],
      ['client_reference_id', input.attempt],
      ['metadata[icpe_attempt]', input.attempt],
      ['metadata[icpe_registration]', input.registrationId],
      // Metadane PŁATNOŚCI — zdarzenia `charge.*` / `refund.*` nie niosą metadanych sesji.
      ['payment_intent_data[metadata][icpe_attempt]', input.attempt],
      ['payment_intent_data[metadata][icpe_registration]', input.registrationId],
      ['payment_intent_data[description]', input.description.slice(0, 500)],
      ['payment_intent_data[statement_descriptor_suffix]', cfg.descriptorSuffix],
      // E-mail tylko do wypełnienia pola na stronie Stripe. Celowo BEZ `receipt_email` (wymusiłby paragon Stripe).
      ['customer_email', input.email],
      ['expires_at', input.expiresAt],
      ['locale', CHECKOUT_LOCALES.includes(lang) ? lang : null],
      // Tylko karta (z portfelami Apple Pay / Google Pay). W wersji API 2026-11-18 lista metod to filtr
      // `allowed_payment_method_types` (parametr `payment_method_types` nie występuje już na liście parametrów).
      ['allowed_payment_method_types[0]', 'card'],
      // Stałe cenniki w trzech walutach — gość płaci dokładnie kwotę zgłoszenia, bez przewalutowania po stronie Stripe.
      ['adaptive_pricing[enabled]', 'false'],
      ['submit_type', 'pay'],
    ]);
    const json = await this.json(await this.http('POST', '/v1/checkout/sessions', { body, idempotencyKey: `icpe-cs-${input.attemptId}` }));
    const s = parseStripeSession(json);
    if (!s) throw new StripeError('odpowiedź bez identyfikatora sesji', 'bad_response');
    if (!StripeService.isCheckoutUrl(s.url)) throw new StripeError('odpowiedź bez poprawnego adresu strony płatności', 'bad_response');
    return { id: s.id, url: s.url, expiresAt: s.expiresAt, livemode: s.livemode };
  }

  /** `GET /v1/checkout/sessions/{id}` — sprawdzenie przy powrocie gościa. */
  async retrieveSession(id: string): Promise<StripeSession> {
    if (!isStripeId(id, 'cs')) throw new StripeError('niepoprawny identyfikator sesji', 'bad_input');
    const s = parseStripeSession(await this.json(await this.http('GET', `/v1/checkout/sessions/${encodeURIComponent(id)}`)));
    if (!s) throw new StripeError('nieczytelna odpowiedź', 'bad_response');
    return s;
  }

  /** `POST /v1/checkout/sessions/{id}/expire` — tylko sesja `open`; błąd, gdy już wygasła albo opłacona. */
  async expireSession(id: string): Promise<StripeSession> {
    if (!isStripeId(id, 'cs')) throw new StripeError('niepoprawny identyfikator sesji', 'bad_input');
    const s = parseStripeSession(await this.json(await this.http('POST', `/v1/checkout/sessions/${encodeURIComponent(id)}/expire`)));
    if (!s) throw new StripeError('nieczytelna odpowiedź', 'bad_response');
    return s;
  }

  /**
   * `GET /v1/payment_intents/{id}?expand[]=latest_charge.balance_transaction` — transakcja salda wpłaty.
   * Zaraz po płatności transakcja salda może jeszcze nie istnieć (`balanceTxn = null`).
   */
  async retrievePaymentIntent(id: string): Promise<{ id: string; status: string | null; attempt: string | null; charge: string | null; balanceTxn: StripeBalanceTxn | null; balanceTxnId: string | null }> {
    if (!isStripeId(id, 'pi')) throw new StripeError('niepoprawny identyfikator płatności', 'bad_input');
    const json = await this.json(await this.http('GET', `/v1/payment_intents/${encodeURIComponent(id)}?${form([['expand[]', 'latest_charge.balance_transaction']])}`));
    const charge = json.latest_charge && typeof json.latest_charge === 'object' ? (json.latest_charge as Record<string, unknown>) : null;
    const bt = charge?.balance_transaction;
    return {
      id,
      status: str(json.status),
      attempt: meta(json, 'icpe_attempt'),
      charge: charge ? str(charge.id) : idOf(json.latest_charge),
      balanceTxn: parseStripeBalanceTxn(bt),
      balanceTxnId: idOf(bt),
    };
  }

  /** `GET /v1/balance_transactions/{id}` — prowizja, netto, kurs. */
  async retrieveBalanceTransaction(id: string): Promise<StripeBalanceTxn> {
    if (!isStripeId(id, 'txn')) throw new StripeError('niepoprawny identyfikator transakcji salda', 'bad_input');
    const b = parseStripeBalanceTxn(await this.json(await this.http('GET', `/v1/balance_transactions/${encodeURIComponent(id)}`)));
    if (!b) throw new StripeError('nieczytelna odpowiedź', 'bad_response');
    return b;
  }

  /**
   * `POST /v1/refunds` — wysyłane DOKŁADNIE RAZ (bez ponowień: po błędzie sieci / 5xx zwrot mógł się wykonać,
   * a ten sam klucz idempotencji oddałby zapisany błąd). Zawsze z kwotą (także zwrot całości).
   */
  async createRefund(paymentIntent: string, amountMinor: number, refundRowId: string): Promise<StripeRefundResult> {
    if (!stripeConfig().ready) return { outcome: 'rejected', codes: ['not_configured'], httpStatus: null };
    if (!isStripeId(paymentIntent, 'pi')) return { outcome: 'rejected', codes: ['bad_transaction_id'], httpStatus: null };
    if (!Number.isInteger(amountMinor) || amountMinor <= 0) return { outcome: 'rejected', codes: ['bad_amount'], httpStatus: null };
    let res: Response;
    try {
      res = await this.http('POST', '/v1/refunds', {
        body: form([
          ['payment_intent', paymentIntent],
          ['amount', amountMinor],
          ['reason', 'requested_by_customer'],
          ['metadata[icpe_refund]', refundRowId],
        ]),
        idempotencyKey: `icpe-refund-${refundRowId}`,
      });
    } catch (e) {
      if (e instanceof StripeError && e.code === 'not_configured') return { outcome: 'rejected', codes: ['not_configured'], httpStatus: null };
      return { outcome: 'uncertain', why: e instanceof StripeError ? e.message : 'błąd połączenia', httpStatus: null };
    }
    const status = res.status;
    let json: Record<string, unknown>;
    try {
      json = await this.json(res);
    } catch (e) {
      if (!(e instanceof StripeError)) return { outcome: 'uncertain', why: 'nieczytelna odpowiedź', httpStatus: status };
      if (e.code === 'auth') return { outcome: 'rejected', codes: ['auth_failed', ...(e.stripeCode ? [e.stripeCode] : [])], httpStatus: status };
      if (e.code === 'rejected') return { outcome: 'rejected', codes: [e.stripeCode ?? `http_${status}`], httpStatus: status };
      // 429 przy POST, 408, 409, 5xx, odpowiedź 2xx bez JSON-a — nie wiemy, czy zwrot powstał.
      return { outcome: 'uncertain', why: e.message, httpStatus: status };
    }
    const r = parseStripeRefund(json);
    if (!r) return { outcome: 'uncertain', why: 'odpowiedź bez identyfikatora zwrotu', httpStatus: status };
    return { outcome: 'ok', status: r.status, refundId: r.id, httpStatus: status, balanceTransaction: r.balanceTransaction };
  }

  /** `GET /v1/refunds?payment_intent=pi_…` — uzgadnianie zwrotu „do wyjaśnienia” (szukamy `metadata.icpe_refund`). */
  async listRefunds(paymentIntent: string): Promise<StripeRefund[]> {
    if (!isStripeId(paymentIntent, 'pi')) throw new StripeError('niepoprawny identyfikator płatności', 'bad_input');
    const json = await this.json(await this.http('GET', `/v1/refunds?${form([['payment_intent', paymentIntent], ['limit', 100]])}`));
    return (Array.isArray(json.data) ? json.data : []).map(parseStripeRefund).filter((r): r is StripeRefund => !!r);
  }
}
