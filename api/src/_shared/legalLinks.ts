/**
 * Adresy dokumentów prawnych organizatora (polityka prywatności / RODO, regulamin) — panel ▸ Ustawienia.
 * System NIE przechowuje treści dokumentów: tylko adresy stron, osobno dla języków (wszystkie opcjonalne).
 * Formularz zapisu linkuje do nich w kroku zgód (zawsze w nowej karcie); gdy adresu brak — tekst zgody bez linku.
 * Plik bez importów wykonywalnych (lustro: api/src/_shared/legalLinks.ts).
 */

export const LEGAL_LINK_KINDS = ['privacy', 'terms'] as const;
export type LegalLinkKind = (typeof LEGAL_LINK_KINDS)[number];
export const LEGAL_LINK_LANGS = ['pl', 'en', 'it', 'ko', 'zh'] as const;
export type LegalLinkLang = (typeof LEGAL_LINK_LANGS)[number];
export type LegalLinks = Record<LegalLinkKind, Partial<Record<LegalLinkLang, string>>>;

export const LEGAL_URL_MAX = 500;

/** Pusty zestaw (brak adresów → formularz pokazuje zgody zwykłym tekstem). */
export function emptyLegalLinks(): LegalLinks {
  return { privacy: {}, terms: {} };
}

/** Dozwolony adres: wyłącznie pełny `https://…` (bez spacji, cudzysłowów i znaków sterujących). */
export function isLegalUrl(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const s = v.trim();
  if (!s || s.length > LEGAL_URL_MAX) return false;
  if (!/^https:\/\/[^\s"'<>\\`]+$/i.test(s)) return false;
  const host = s.slice(8).split(/[/?#]/)[0];
  return /^[a-z0-9.-]+\.[a-z]{2,}(:\d+)?$/i.test(host);
}

/**
 * Porządkuje dane z panelu / bazy: tylko znane rodzaje i języki, tylko poprawne adresy https.
 * `notes` — uwagi po polsku do odrzuconych wartości (dla panelu).
 */
export function normalizeLegalLinks(raw: unknown): { links: LegalLinks; notes: string[] } {
  const links = emptyLegalLinks();
  const notes: string[] = [];
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  for (const kind of LEGAL_LINK_KINDS) {
    const v = src[kind];
    const map: Record<string, unknown> =
      typeof v === 'string' ? { pl: v } : v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
    for (const lang of LEGAL_LINK_LANGS) {
      const u = map[lang];
      if (u == null || (typeof u === 'string' && !u.trim())) continue;
      if (isLegalUrl(u)) links[kind][lang] = u.trim();
      else notes.push(`${kind === 'privacy' ? 'Polityka prywatności / RODO' : 'Regulamin'} (${lang.toUpperCase()}): adres musi zaczynać się od https:// — pominięto.`);
    }
  }
  return { links, notes };
}

/**
 * Adres dla języka gościa: język → EN → PL → pierwszy wpisany; brak jakiegokolwiek → null (zgoda bez linku).
 * Polski gość nie dostaje wersji angielskiej, jeśli jest polska (kolejność zapasu dla `pl`: PL → EN → pierwszy).
 */
export function pickLegalUrl(links: LegalLinks | null | undefined, kind: LegalLinkKind, lang?: string | null): string | null {
  const map = links?.[kind];
  if (!map || typeof map !== 'object') return null;
  const l = String(lang ?? '').slice(0, 2).toLowerCase();
  const order = [l, ...(l === 'pl' ? ['pl', 'en'] : ['en', 'pl']), ...LEGAL_LINK_LANGS];
  for (const k of order) {
    const u = (map as Record<string, unknown>)[k];
    if (isLegalUrl(u)) return u.trim();
  }
  return null;
}
