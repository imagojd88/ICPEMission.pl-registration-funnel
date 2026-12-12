/**
 * Wielowalutowość: STAŁE cenniki EUR / USD obok cennika bazowego eventu (zwykle PLN).
 *
 * Decyzje właściciela (12.12.2026):
 *  1. Cenniki walut są stałe — kwoty wpisuje admin, nic nie jest przeliczane po kursie.
 *  2. Waluta gościa wynika z KRAJU ZAMIESZKANIA zgłaszającego: Polska → PLN, pozostała Europa → EUR,
 *     reszta świata → USD. Gdy kraju brak (stare kanały) → język: pl → PLN, en / it → EUR, ko / zh → USD.
 *     Event bez cennika w wynikowej walucie → waluta bazowa eventu.
 *  3. Waluta jest zapisywana w zgłoszeniu (`Registration.currency`) i od tej chwili wszystko dla tego
 *     zgłoszenia liczy się z cennika tej waluty: `pricingFor(config, registration.currency)`.
 *
 * Model (`PricingConfig.currencies`, addytywny): dla każdej waluty obcej komplet KWOT; wszystko, co nie
 * jest kwotą (pokoje, pojemności, limity, progi wiekowe i ich procenty, daty i nazwy poziomów cen,
 * harmonogram wpłat, kody rabatowe procentowe, diety, dodatki i ich limity), jest WSPÓLNE.
 *
 * `pricingFor(config, currency)` zwraca zwykły `PricingConfig` w danej walucie — reszta silnika
 * (`pricingAt`, `computePrice`, `priceLevels`, `buildSchedule`, dodatki) działa bez rozgałęzień.
 *
 * Plik bez importów wykonywalnych (testy `node --test` na samych .ts).
 */

import type { PricingConfig } from './pricing';

export type CurrencyCode = 'PLN' | 'EUR' | 'USD';
export const CURRENCY_CODES: readonly CurrencyCode[] = ['PLN', 'EUR', 'USD'];

/** Kwoty jednego poziomu cen w walucie obcej (klucz = `PriceTier.id`; daty i nazwy są wspólne). */
export interface CurrencyTierPricing {
  mealsFee?: number;
  formationFee?: number;
  overnightMealsFee?: number;
  /** id typu zakwaterowania → cena (jednostka jak w cenniku waluty: za noc albo za pobyt) */
  rooms?: Record<string, number>;
}

/** Cennik jednej waluty obcej — same kwoty. */
export interface CurrencyPricing {
  /**
   * true = ceny typów zakwaterowania i „wyżywienie nocujących” w tej walucie są podane ZA CAŁY POBYT
   * (nie za noc). Pozwala wpisać okrągłe kwoty z ulotki, które nie dzielą się przez liczbę nocy.
   * Wyżywienie (`mealsFee`) i opłata formacyjna są za pobyt zawsze.
   */
  perStay?: boolean;
  formationFee?: number;
  mealsFee?: number;
  overnightMealsFee?: number;
  options?: { transport?: number; bedding?: number };
  /** id typu zakwaterowania → cena (za osobę albo za pokój — jak `priceUnit` typu) */
  rooms?: Record<string, number>;
  /** zniżka kwotowa wyżywienia progu wiekowego: `String(ltAge)` → kwota */
  bracketMealsDiscounts?: Record<string, number>;
  /** id dodatku z limitem → cena za sztukę */
  addons?: Record<string, number>;
  /** id poziomu cen → kwoty tego poziomu */
  tiers?: Record<string, CurrencyTierPricing>;
}

export type CurrencyPricingMap = Partial<Record<CurrencyCode, CurrencyPricing>>;

/**
 * „Europa” w regule waluty (→ EUR; Polska osobno → PLN). Kody ISO 3166-1 alpha-2.
 * UE, EOG, Wielka Brytania (z dependencjami i Gibraltarem), Szwajcaria, mikropaństwa, Bałkany Zachodnie
 * (z Kosowem — kod użytkowy XK), Ukraina, Mołdawia, terytoria europejskie państw nordyckich.
 * Rosja (RU), Białoruś (BY) i Turcja (TR) celowo POZA listą → USD.
 */
export const EUROPE_EUR_COUNTRIES: readonly string[] = [
  // Unia Europejska (27)
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
  // EOG poza UE
  'IS', 'LI', 'NO',
  // Wielka Brytania, dependencje Korony, Gibraltar
  'GB', 'GG', 'JE', 'IM', 'GI',
  // Szwajcaria
  'CH',
  // mikropaństwa
  'AD', 'MC', 'SM', 'VA',
  // Bałkany Zachodnie
  'AL', 'BA', 'ME', 'MK', 'RS', 'XK',
  // Ukraina, Mołdawia
  'UA', 'MD',
  // terytoria europejskie: Wyspy Owcze, Wyspy Alandzkie, Svalbard i Jan Mayen
  'FO', 'AX', 'SJ',
];
const EUROPE = new Set(EUROPE_EUR_COUNTRIES);

/** Zapisy Polski (jak w `onlinePayments.ts` — kopia celowa, moduły shared importują między sobą tylko typy). */
const POLAND = new Set([
  'PL', 'POL', '616', 'POLSKA', 'POLAND', 'POLONIA', 'POLEN', 'POLOGNE', 'POLSKO', 'RP',
  'RZECZPOSPOLITA POLSKA', 'REPUBLIC OF POLAND', '폴란드', '波兰', '波蘭',
]);

function normCountry(v: unknown): string {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  return String(v).trim().normalize('NFD').replace(/\p{M}/gu, '').normalize('NFC').replace(/[.]/g, '').replace(/\s+/g, ' ').toUpperCase();
}

export function normalizeCurrency(v: unknown): CurrencyCode | undefined {
  const c = typeof v === 'string' ? v.trim().toUpperCase() : '';
  return (CURRENCY_CODES as readonly string[]).includes(c) ? (c as CurrencyCode) : undefined;
}

/** Waluta bazowa eventu (ta, w której wpisany jest cennik główny). */
export function baseCurrency(config: { currency?: unknown } | null | undefined): CurrencyCode {
  return normalizeCurrency(config?.currency) ?? 'PLN';
}

/**
 * Waluta wynikająca z samej reguły (bez sprawdzania, czy event ma taki cennik).
 * Kraj: Polska → PLN, Europa (lista wyżej) → EUR, inny kod ISO → USD.
 * Kraju brak albo nierozpoznany zapis (np. nazwa) → język: pl → PLN, ko / zh → USD, pozostałe (en, it…) → EUR.
 */
export function preferredCurrency(country: unknown, locale: unknown): CurrencyCode {
  const c = normCountry(country);
  if (c) {
    if (POLAND.has(c)) return 'PLN';
    if (/^[A-Z]{2}$/.test(c)) return EUROPE.has(c) ? 'EUR' : 'USD';
  }
  const l = typeof locale === 'string' ? locale.trim().toLowerCase().split(/[-_]/)[0] : '';
  if (l === 'pl') return 'PLN';
  if (l === 'ko' || l === 'zh') return 'USD';
  if (l === 'en' || l === 'it') return 'EUR';
  // Nieznany język i brak kraju: nie zgadujemy — waluta bazowa (obsługuje to `currencyFor`).
  return 'PLN';
}

/**
 * Waluta gościa: reguła kraj → język, ograniczona do walut, w których event MA cennik.
 * @param available waluty z kompletnym cennikiem (`availableCurrencies(config)`)
 * @param base      waluta bazowa eventu — wynik, gdy event nie ma cennika w walucie z reguły
 */
export function currencyFor(country: unknown, locale: unknown, available: readonly string[] | null | undefined, base: CurrencyCode = 'PLN'): CurrencyCode {
  const want = preferredCurrency(country, locale);
  return want === base || (Array.isArray(available) && available.includes(want)) ? want : base;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const amount = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const positive = (v: unknown): boolean => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Cennik waluty obcej z konfiguracji (albo null: brak, waluta bazowa, zły kształt). */
export function currencyPricing(config: PricingConfig | null | undefined, currency: unknown): CurrencyPricing | null {
  const cur = normalizeCurrency(currency);
  if (!config || !cur || cur === baseCurrency(config)) return null;
  const block = (config as { currencies?: unknown }).currencies;
  const cp = isObj(block) ? block[cur] : undefined;
  return isObj(cp) ? (cp as CurrencyPricing) : null;
}

/**
 * Braki w cenniku waluty obcej — lista opisów po polsku (pusta = cennik kompletny).
 * Wymagane jest wszystko, co w cenniku bazowym ma kwotę > 0 albo co poziom cen nadpisuje:
 * brak kwoty oznaczałby „za darmo” albo poziom cen, który nie podnosi ceny.
 */
export function currencyPricingGaps(config: PricingConfig | null | undefined, currency: unknown): string[] {
  const cur = normalizeCurrency(currency);
  const cp = currencyPricing(config, currency);
  if (!config || !cur) return ['Nieznana waluta.'];
  if (!cp) return [`Brak cennika ${cur}.`];
  const out: string[] = [];
  const name = (n: unknown, fallback: string) => (typeof n === 'string' ? n : isObj(n) ? String(n.pl ?? n.en ?? Object.values(n)[0] ?? fallback) : fallback) || fallback;
  if (config.free) return out;
  if (positive(config.formationFee) && amount(cp.formationFee) === undefined) out.push('opłata formacyjna');
  if (positive(config.mealsFee) && amount(cp.mealsFee) === undefined) out.push('wyżywienie');
  if (positive(config.overnightMealsFee) && amount(cp.overnightMealsFee) === undefined) out.push('wyżywienie nocujących');
  if (positive(config.options?.transport) && amount(cp.options?.transport) === undefined) out.push('transport');
  if (positive(config.options?.bedding) && amount(cp.options?.bedding) === undefined) out.push('pościel');
  for (const r of config.rooms ?? []) {
    if (amount(cp.rooms?.[String(r.id)]) === undefined) out.push(`cena zakwaterowania „${name(r.name, String(r.id))}”`);
  }
  for (const b of config.childBrackets ?? []) {
    if (positive(b.mealsDiscountAmount) && amount(cp.bracketMealsDiscounts?.[String(b.ltAge)]) === undefined) out.push(`zniżka kwotowa wyżywienia dla dzieci do ${b.ltAge} lat`);
  }
  for (const a of Array.isArray(config.addons) ? config.addons : []) {
    if (positive(Number(a?.price)) && amount(cp.addons?.[String(a.id)]) === undefined) out.push(`cena dodatku „${name(a.name, String(a.id))}”`);
  }
  for (const t of config.priceTiers ?? []) {
    if (!t || typeof t.id !== 'string') continue;
    const ct = cp.tiers?.[t.id];
    const tn = name(t.name, t.id);
    if (typeof t.mealsFee === 'number' && amount(ct?.mealsFee) === undefined) out.push(`poziom „${tn}”: wyżywienie`);
    if (typeof t.formationFee === 'number' && amount(ct?.formationFee) === undefined) out.push(`poziom „${tn}”: opłata formacyjna`);
    if (typeof t.overnightMealsFee === 'number' && amount(ct?.overnightMealsFee) === undefined) out.push(`poziom „${tn}”: wyżywienie nocujących`);
    for (const r of config.rooms ?? []) {
      if (typeof t.rooms?.[String(r.id)] === 'number' && amount(ct?.rooms?.[String(r.id)]) === undefined) out.push(`poziom „${tn}”: cena zakwaterowania „${name(r.name, String(r.id))}”`);
    }
  }
  return out;
}

/** Waluty obce wpisane w konfiguracji (także niekompletne) — dla panelu. */
export function configuredCurrencies(config: PricingConfig | null | undefined): CurrencyCode[] {
  if (!config) return [];
  return CURRENCY_CODES.filter((c) => !!currencyPricing(config, c));
}

/**
 * Waluty, w których gość może się zapisać: bazowa + obce z KOMPLETNYM cennikiem.
 * Niekompletny cennik waluty jest traktowany jak brak (gość dostaje walutę bazową) — bezpieczniej
 * niż policzyć brakującą kwotę jako 0.
 */
export function availableCurrencies(config: PricingConfig | null | undefined): CurrencyCode[] {
  const base = baseCurrency(config);
  if (!config || config.free) return [base];
  return [base, ...CURRENCY_CODES.filter((c) => c !== base && !!currencyPricing(config, c) && currencyPricingGaps(config, c).length === 0)];
}

/** Waluta nowego zgłoszenia: kraj zamieszkania z kontaktu (`countryCode` / `country`), potem język. */
export function registrationCurrency(config: PricingConfig | null | undefined, contact: unknown, locale: unknown): CurrencyCode {
  const c = (contact ?? {}) as { country?: unknown; countryCode?: unknown };
  const country = [c.countryCode, c.country].find((v) => typeof v === 'string' && v.trim());
  return currencyFor(country, locale, availableCurrencies(config), baseCurrency(config));
}

/**
 * Cennik eventu w danej walucie jako zwykły `PricingConfig`.
 *  - waluta bazowa, brak waluty, brak cennika tej waluty → `config` bez zmian (ta sama referencja),
 *  - waluta obca: kwoty z `currencies[waluta]`, wszystko inne (pokoje, limity, progi, daty poziomów,
 *    harmonogram, kody) z cennika bazowego; `currency` = waluta; blok `currencies` jest zdejmowany.
 * Kwota, której w cenniku waluty brakuje, liczy się jako 0 — dlatego zapis w panelu wymaga kompletu,
 * a `availableCurrencies` pomija cenniki niekompletne.
 */
export function pricingFor<T extends PricingConfig | null | undefined>(config: T, currency: unknown): T {
  const cur = normalizeCurrency(currency);
  const cp = currencyPricing(config, currency);
  if (!config || !cur || !cp) return config;
  const num = (v: unknown) => amount(v) ?? 0;
  const { currencies: _drop, ...rest } = config as PricingConfig & { currencies?: unknown };
  void _drop;
  const out: PricingConfig = {
    ...rest,
    currency: cur,
    roomPricePer: cp.perStay ? 'stay' : 'night',
    formationFee: num(cp.formationFee),
    mealsFee: num(cp.mealsFee),
    ...(config.overnightMealsFee !== undefined || cp.overnightMealsFee !== undefined ? { overnightMealsFee: num(cp.overnightMealsFee) } : {}),
    options: { ...config.options, transport: num(cp.options?.transport), bedding: num(cp.options?.bedding) },
    rooms: (config.rooms ?? []).map((r) => ({ ...r, perPerson: num(cp.rooms?.[String(r.id)]) })),
    childBrackets: (config.childBrackets ?? []).map((b) => {
      if (b.mealsDiscountAmount === undefined && cp.bracketMealsDiscounts?.[String(b.ltAge)] === undefined) return b;
      return { ...b, mealsDiscountAmount: num(cp.bracketMealsDiscounts?.[String(b.ltAge)]) };
    }),
    ...(Array.isArray(config.addons)
      ? { addons: config.addons.map((a) => (a && typeof a === 'object' ? { ...a, price: num(cp.addons?.[String(a.id)]) } : a)) }
      : {}),
    ...(Array.isArray(config.priceTiers)
      ? {
          priceTiers: config.priceTiers.map((t) => {
            const ct = (t && cp.tiers?.[String(t.id)]) || {};
            const { mealsFee: _m, formationFee: _f, overnightMealsFee: _o, rooms: _r, ...meta } = t;
            void _m; void _f; void _o; void _r;
            const rooms: Record<string, number> = {};
            for (const [k, v] of Object.entries(ct.rooms ?? {})) if (amount(v) !== undefined) rooms[k] = v as number;
            return {
              ...meta,
              ...(amount(ct.mealsFee) !== undefined ? { mealsFee: ct.mealsFee } : {}),
              ...(amount(ct.formationFee) !== undefined ? { formationFee: ct.formationFee } : {}),
              ...(amount(ct.overnightMealsFee) !== undefined ? { overnightMealsFee: ct.overnightMealsFee } : {}),
              ...(Object.keys(rooms).length ? { rooms } : {}),
            };
          }),
        }
      : {}),
  };
  return out as T;
}

// ── Dane do przelewu per waluta ─────────────────────────────────────────────────────────────

/** Dane do przelewu (strona eventu: `RegistrationPage.paymentInfo`). */
export interface TransferDetails {
  recipient?: string;
  account?: string;
  swift?: string;
  bankName?: string;
  bankAddress?: string;
}
export const TRANSFER_FIELDS: ReadonlyArray<keyof TransferDetails> = ['recipient', 'account', 'swift', 'bankName', 'bankAddress'];

/**
 * Dane do przelewu właściwe dla waluty zgłoszenia.
 *  - waluta bazowa eventu → pola główne `paymentInfo` (jak dotąd),
 *  - waluta obca → `paymentInfo.byCurrency[waluta]` (osobny rachunek); NIGDY rachunek z innej waluty.
 * `null` = brak numeru rachunku w tej walucie (przelew w tej walucie niedostępny).
 */
export function transferDetailsFor(paymentInfo: unknown, currency: unknown, base: unknown = 'PLN'): TransferDetails | null {
  if (!isObj(paymentInfo)) return null;
  const cur = normalizeCurrency(currency) ?? normalizeCurrency(base) ?? 'PLN';
  const b = normalizeCurrency(base) ?? 'PLN';
  const src = cur === b ? paymentInfo : isObj(paymentInfo.byCurrency) ? paymentInfo.byCurrency[cur] : null;
  if (!isObj(src)) return null;
  const out: TransferDetails = {};
  for (const k of TRANSFER_FIELDS) {
    const v = src[k];
    if (typeof v === 'string' && v.trim()) out[k] = v.trim();
  }
  return out.account ? out : null;
}
