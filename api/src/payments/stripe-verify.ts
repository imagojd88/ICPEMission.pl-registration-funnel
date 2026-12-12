/**
 * Weryfikacja podpisu zdarzenia webhooka Stripe — czysta funkcja: bez Nest, bez sieci, NIC nie loguje.
 * Kroki wg docs.stripe.com/webhooks ▸ „Verify webhook signatures manually” (plan docs/21, sekcja 5):
 *  1. surowe ciało i nagłówek `Stripe-Signature` obecne (ciało ≤ 1 MB);
 *  2. nagłówek rozbity po `,`, każdy element po PIERWSZYM `=`; zostają `t` i WSZYSTKIE `v1`
 *     (`v0`, `secret`, `destination`, `payload` i wpisy nieznane są pomijane);
 *  3. `signed_payload = t + "." + surowe ciało`;
 *  4. HMAC-SHA256 kluczem = sekret punktu końcowego (w całości, jako tekst, razem z `whsec_`), zapis szesnastkowy;
 *  5. porównanie w stałym czasie z KAŻDYM `v1` (wystarczy jeden zgodny — rotacja sekretu);
 *  6. dopiero po zgodnym podpisie tolerancja czasu (domyślnie 300 s; 0 nie wyłącza kontroli);
 *  7. dopiero potem `JSON.parse`; wymagane `id`, `type`, `data.object`;
 *  8. `livemode` zgodne ze środowiskiem.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export type StripeVerifyFailure =
  | 'NOT_CONFIGURED' | 'NO_BODY' | 'NO_SIGNATURE' | 'BAD_HEADER' | 'NO_TIMESTAMP' | 'NO_V1'
  | 'BAD_SIGNATURE' | 'TIMESTAMP_OUT_OF_TOLERANCE' | 'BAD_JSON' | 'BAD_EVENT' | 'LIVEMODE_MISMATCH';

export interface StripeEvent {
  id: string;
  type: string;
  livemode: boolean;
  /** czas utworzenia zdarzenia (sekundy epoki); 0 gdy brak */
  created: number;
  object: Record<string, unknown>;
}

export type StripeVerifyResult = { ok: true; event: StripeEvent } | { ok: false; reason: StripeVerifyFailure };

export interface StripeVerifyInput {
  /** dokładnie te bajty, które przyszły */
  rawBody: Buffer | string | null | undefined;
  /** wartość nagłówka Stripe-Signature */
  header: string | null | undefined;
  /** sekret punktu końcowego (whsec_…) */
  secret: string;
  /** STRIPE_ENV === 'live' */
  expectLivemode: boolean;
  /** domyślnie 300; wartości ≤ 0 i nieliczbowe traktowane jak 300 (0 NIE wyłącza kontroli świeżości) */
  toleranceSec?: number;
  now?: Date;
}

export const STRIPE_DEFAULT_TOLERANCE_SEC = 300;
const MAX_BODY_BYTES = 1024 * 1024;
const MAX_HEADER_CHARS = 4096;
const MAX_HEADER_ENTRIES = 20;

export function verifyStripeEvent(input: StripeVerifyInput): StripeVerifyResult {
  const fail = (reason: StripeVerifyFailure): StripeVerifyResult => ({ ok: false, reason });
  const secret = typeof input.secret === 'string' ? input.secret : '';
  if (!secret) return fail('NOT_CONFIGURED');

  const body =
    typeof input.rawBody === 'string' ? Buffer.from(input.rawBody, 'utf8') : Buffer.isBuffer(input.rawBody) ? input.rawBody : null;
  if (!body || body.length === 0 || body.length > MAX_BODY_BYTES) return fail('NO_BODY');

  const header = typeof input.header === 'string' ? input.header.trim() : '';
  if (!header) return fail('NO_SIGNATURE');
  if (header.length > MAX_HEADER_CHARS) return fail('BAD_HEADER');
  const parts = header.split(',');
  if (parts.length > MAX_HEADER_ENTRIES) return fail('BAD_HEADER');

  let t: string | null = null;
  const v1: string[] = [];
  for (const part of parts) {
    const i = part.indexOf('=');
    if (i <= 0) continue; // wpis bez `=` — pomijamy jak nieznany
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (key === 't') {
      if (t === null) t = value;
    } else if (key === 'v1') {
      v1.push(value);
    }
    // v0, secret, destination, payload i wszystko inne — pomijane
  }
  if (t === null) return fail('NO_TIMESTAMP');
  if (!/^[0-9]{1,15}$/.test(t)) return fail('BAD_HEADER');
  const ts = Number(t);
  if (!Number.isSafeInteger(ts) || ts <= 0) return fail('BAD_HEADER');
  if (v1.length === 0) return fail('NO_V1');

  const expected = createHmac('sha256', secret).update(`${t}.`, 'utf8').update(body).digest();
  let matched = false;
  for (const candidate of v1) {
    // Tylko 64 znaki szesnastkowe; inna długość / inne znaki = niezgodny (bez wyjątku z timingSafeEqual).
    if (!/^[0-9a-fA-F]{64}$/.test(candidate)) continue;
    const given = Buffer.from(candidate, 'hex');
    if (given.length === expected.length && timingSafeEqual(given, expected)) matched = true;
  }
  if (!matched) return fail('BAD_SIGNATURE');

  const tol = typeof input.toleranceSec === 'number' && Number.isFinite(input.toleranceSec) && input.toleranceSec > 0
    ? input.toleranceSec
    : STRIPE_DEFAULT_TOLERANCE_SEC;
  const nowSec = Math.floor((input.now ?? new Date()).getTime() / 1000);
  if (Math.abs(nowSec - ts) > tol) return fail('TIMESTAMP_OUT_OF_TOLERANCE');

  let json: unknown;
  try {
    json = JSON.parse(body.toString('utf8'));
  } catch {
    return fail('BAD_JSON');
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return fail('BAD_EVENT');
  const e = json as { id?: unknown; type?: unknown; livemode?: unknown; created?: unknown; data?: { object?: unknown } | null };
  const object = e.data && typeof e.data === 'object' ? (e.data as { object?: unknown }).object : null;
  if (typeof e.id !== 'string' || !e.id || typeof e.type !== 'string' || !e.type || !object || typeof object !== 'object' || Array.isArray(object)) {
    return fail('BAD_EVENT');
  }
  const livemode = e.livemode === true;
  if (livemode !== !!input.expectLivemode) return fail('LIVEMODE_MISMATCH');
  return {
    ok: true,
    event: {
      id: e.id.slice(0, 190),
      type: e.type.slice(0, 120),
      livemode,
      created: typeof e.created === 'number' && Number.isFinite(e.created) ? e.created : 0,
      object: object as Record<string, unknown>,
    },
  };
}
