/**
 * Tryby płatności online z ENV — czysty helper na `process.env` (bez Nest, bez importów),
 * żeby mogły z niego korzystać `tpay-config.ts` i `stripe-config.ts` bez zależności cyklicznych.
 *
 * `PAYMENTS_MODE` to lista po przecinku: `mock` (albo puste) | `tpay` | `stripe` | `tpay,stripe`.
 *  - zgodność wstecz: dotychczasowe `tpay` działa bez zmian;
 *  - nieznane słowa są pomijane;
 *  - `mock` razem z innymi = tylko `mock` (awaryjne wyłączenie wszystkiego jednym słowem).
 * Nic tu nie jest logowane.
 */
export interface PaymentsModes {
  /** żaden dostawca nie jest włączony (tryb `mock`) */
  mock: boolean;
  tpay: boolean;
  stripe: boolean;
}

const val = (env: NodeJS.ProcessEnv, key: string) => String(env[key] ?? '').trim();

export function paymentsModes(env: NodeJS.ProcessEnv = process.env): PaymentsModes {
  const words = val(env, 'PAYMENTS_MODE')
    .toLowerCase()
    .split(',')
    .map((w) => w.trim())
    .filter(Boolean);
  if (words.includes('mock')) return { mock: true, tpay: false, stripe: false };
  const tpay = words.includes('tpay');
  const stripe = words.includes('stripe');
  return { mock: !tpay && !stripe, tpay, stripe };
}

/**
 * Publiczny adres API (z prefiksem, jeśli API go używa), bez końcowego ukośnika; '' = brak albo nie-https.
 * Ta sama reguła co w `tpayConfig()` (tam zostaje własna kopia — nie ruszamy działającego kodu Tpay).
 */
export function publicApiUrl(env: NodeJS.ProcessEnv = process.env): string {
  let url = val(env, 'API_PUBLIC_URL').replace(/\/+$/, '');
  if (url && !/^https:\/\//i.test(url)) url = '';
  const prefix = val(env, 'API_PREFIX').replace(/^\/+|\/+$/g, '');
  if (url && prefix && !url.endsWith(`/${prefix}`)) url = `${url}/${prefix}`;
  return url;
}
