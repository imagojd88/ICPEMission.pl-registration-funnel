/**
 * Konfiguracja Stripe z ENV — czysty helper na `process.env` (wzorem `tpay-config.ts`).
 * Nic tu nie jest logowane; wartości klucza i sekretu nie wychodzą poza `stripeConfig()` —
 * na zewnątrz (panel) idą wyłącznie tak / nie oraz RODZAJ klucza rozpoznany po prefiksie.
 */
import { paymentsModes, publicApiUrl } from './payments-config';

export type StripeEnv = 'test' | 'live';

/** Wersja API Stripe przypięta w kodzie (nagłówek `Stripe-Version`); `STRIPE_API_VERSION` może ją nadpisać. */
export const STRIPE_API_VERSION = '2026-11-18.endive';
export const STRIPE_API_BASE = 'https://api.stripe.com';
export const STRIPE_DEFAULT_DESCRIPTOR_SUFFIX = 'EVENT REG';

/** Zdarzenia do zaznaczenia przy tworzeniu punktu końcowego webhooka (snapshot). Celowo BEZ `payment_intent.succeeded`. */
export const STRIPE_WEBHOOK_EVENTS: readonly string[] = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'checkout.session.async_payment_failed',
  'checkout.session.expired',
  'charge.updated',
  'charge.refunded',
  'refund.created',
  'refund.updated',
  'refund.failed',
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.closed',
  'charge.dispute.funds_withdrawn',
  'charge.dispute.funds_reinstated',
];

export interface StripeConfig {
  /** `stripe` jest na liście `PAYMENTS_MODE` */
  enabled: boolean;
  /** STRIPE_ENV: `test` (domyślnie — literówka nie przełączy na produkcję) | `live` */
  env: StripeEnv;
  secretKey: string;
  webhookSecret: string;
  apiPublicUrl: string;
  /** adres punktu końcowego do wklejenia w Stripe; '' gdy brak API_PUBLIC_URL */
  webhookUrl: string;
  apiVersion: string;
  /** sufiks opisu na wyciągu karty (zweryfikowany; domyślnie `EVENT REG`) */
  descriptorSuffix: string;
  /** rodzaj klucza z PREFIKSU: ograniczony (`rk_`) / pełny (`sk_`) / null (brak albo nieznany prefiks) */
  keyKind: 'restricted' | 'full' | null;
  /** tryb klucza z PREFIKSU (`…_test_` / `…_live_`) */
  keyMode: StripeEnv | null;
  /** prefiks klucza zgadza się ze STRIPE_ENV */
  keyModeMatches: boolean;
  /** nazwy brakujących / błędnych zmiennych (puste = komplet) */
  missing: string[];
  /** `stripe` włączony, komplet zmiennych i klucz pasuje do środowiska */
  ready: boolean;
}

const val = (env: NodeJS.ProcessEnv, key: string) => String(env[key] ?? '').trim();

/** 2–10 znaków: litery łacińskie, cyfry, spacja; co najmniej jedna litera. Inaczej → wartość domyślna. */
export function cleanDescriptorSuffix(v: string): string {
  const s = v.trim().toUpperCase();
  return /^[A-Z0-9 ]{2,10}$/.test(s) && /[A-Z]/.test(s) ? s : STRIPE_DEFAULT_DESCRIPTOR_SUFFIX;
}

export function stripeConfig(env: NodeJS.ProcessEnv = process.env): StripeConfig {
  const enabled = paymentsModes(env).stripe;
  const stripeEnv: StripeEnv = val(env, 'STRIPE_ENV').toLowerCase() === 'live' ? 'live' : 'test';
  const secretKey = val(env, 'STRIPE_SECRET_KEY');
  const webhookSecret = val(env, 'STRIPE_WEBHOOK_SECRET');
  const apiPublicUrl = publicApiUrl(env);
  const m = /^(sk|rk)_(test|live)_[A-Za-z0-9]+$/.exec(secretKey);
  const keyKind = m ? (m[1] === 'rk' ? 'restricted' : 'full') : null;
  const keyMode = m ? (m[2] as StripeEnv) : null;
  const keyModeMatches = keyMode !== null && keyMode === stripeEnv;
  const rawVersion = val(env, 'STRIPE_API_VERSION');
  const apiVersion = /^[0-9]{4}-[0-9]{2}-[0-9]{2}(\.[a-z0-9_]+)?$/.test(rawVersion) ? rawVersion : STRIPE_API_VERSION;
  const missing: string[] = [];
  // Klucz bez rozpoznawalnego prefiksu traktujemy jak brak (nie da się sprawdzić trybu).
  if (!secretKey || !m) missing.push('STRIPE_SECRET_KEY');
  // Sekret podpisu punktu końcowego zawsze zaczyna się od `whsec_`.
  if (!/^whsec_.+/.test(webhookSecret)) missing.push('STRIPE_WEBHOOK_SECRET');
  if (!apiPublicUrl) missing.push('API_PUBLIC_URL');
  return {
    enabled,
    env: stripeEnv,
    secretKey,
    webhookSecret,
    apiPublicUrl,
    webhookUrl: apiPublicUrl ? `${apiPublicUrl}/payments/webhook/stripe` : '',
    apiVersion,
    descriptorSuffix: cleanDescriptorSuffix(val(env, 'STRIPE_DESCRIPTOR_SUFFIX') || STRIPE_DEFAULT_DESCRIPTOR_SUFFIX),
    keyKind,
    keyMode,
    keyModeMatches,
    missing,
    ready: enabled && missing.length === 0 && keyModeMatches,
  };
}
