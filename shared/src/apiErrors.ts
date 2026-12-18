/**
 * Stabilne kody błędów API pokazywanych gościowi (rejestracja, płatność, strona zgłoszenia).
 * API zwraca dotychczasowe pola (`statusCode`, `message` po polsku, `error`) i DODATKOWO `code` oraz — gdy
 * komunikat ma zmienne — `params`. Front tłumaczy znane kody kluczem locale `apierr.<KOD>`; nieznany kod
 * albo brak tłumaczenia → dotychczasowy tekst `message`. Integracje (Personal OS, ICPE Go) czytają `message` jak dotąd.
 * Plik bez importów wykonywalnych (lustro: api/src/_shared/apiErrors.ts).
 */
export const API_ERROR_CODES = [
  'REGISTRATION_CLOSED',
  'REGISTRATION_NOT_OPEN',
  'INVITE_ONLY',
  'ROOM_OVER_CAPACITY',
  'ROOM_REQUIRED',
  'LEADER_DEPOSIT_UNAVAILABLE',
  'LEADER_DEPOSIT_MEMBERS_ONLY',
  'ACCOMMODATION_LOCKED',
  'PAY_NOT_CONFIGURED',
  'PAY_EVENT_DISABLED',
  'PAY_CURRENCY',
  'PAY_NOT_ELIGIBLE',
  'PAY_CANCELLED',
  'PAY_NOTHING_TO_PAY',
  'PAY_BELOW_PROVIDER_MIN',
  'PAY_PROVIDER_NOT_AVAILABLE',
  'PAY_AMOUNT_INVALID',
  'PAY_AMOUNT_BELOW_MIN',
  'PAY_AMOUNT_ABOVE_MAX',
  'PAY_NO_EMAIL',
  'PAY_TOO_MANY_ATTEMPTS',
  'PAY_START_FAILED',
  'PAY_CARD_START_FAILED',
  'PAY_CARD_UNAVAILABLE',
] as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[number];

/** Prefiks kluczy locale z tłumaczeniami kodów. */
export const API_ERROR_KEY_PREFIX = 'apierr.';

export function isApiErrorCode(v: unknown): v is ApiErrorCode {
  return typeof v === 'string' && (API_ERROR_CODES as readonly string[]).includes(v);
}

/** Klucz locale dla kodu błędu; nieznany kod → null (front pokazuje wtedy `message`). */
export function apiErrorKey(code: unknown): string | null {
  return isApiErrorCode(code) ? `${API_ERROR_KEY_PREFIX}${code}` : null;
}

/** Tylko proste wartości (napis / liczba) — trafiają do interpolacji tłumaczenia. */
export function cleanApiErrorParams(params: unknown): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  if (!params || typeof params !== 'object' || Array.isArray(params)) return out;
  for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
    if (!/^[a-zA-Z][a-zA-Z0-9]{0,30}$/.test(k)) continue;
    if (typeof v === 'string') out[k] = v.slice(0, 200);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
  }
  return out;
}

/**
 * Ciało odpowiedzi błędu z kodem: dotychczasowe pola BEZ zmian + `code` (+ `params`).
 * `base` — to, co zwróciłby Nest bez kodu (napis albo obiekt `{ statusCode, message, error? }`).
 */
export function withApiErrorCode(
  base: unknown,
  status: number,
  code: ApiErrorCode,
  params?: Record<string, string | number>,
): Record<string, unknown> {
  const body: Record<string, unknown> =
    base && typeof base === 'object' && !Array.isArray(base) ? { ...(base as Record<string, unknown>) } : { statusCode: status, message: String(base ?? '') };
  body.code = code;
  const p = cleanApiErrorParams(params);
  if (Object.keys(p).length) body.params = p;
  return body;
}

/**
 * Tekst błędu dla gościa: tłumaczenie kodu (gdy front je ma), inaczej dotychczasowy komunikat.
 * `translate(key, params)` ma zwrócić null / '' / sam klucz, gdy tłumaczenia nie ma.
 */
export function apiErrorText(
  err: { code?: unknown; params?: unknown; message?: unknown } | null | undefined,
  translate: (key: string, params: Record<string, string | number>) => string | null | undefined,
): string {
  const fallback = typeof err?.message === 'string' ? err.message : '';
  const key = apiErrorKey(err?.code);
  if (!key) return fallback;
  const out = translate(key, cleanApiErrorParams(err?.params));
  return typeof out === 'string' && out && out !== key ? out : fallback;
}
