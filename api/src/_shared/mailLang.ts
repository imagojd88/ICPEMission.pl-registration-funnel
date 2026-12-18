/**
 * Język maili do gości wydarzeń i język zaproszeń — jedno miejsce reguł (API + testy).
 * Plik bez importów wykonywalnych (lustro: api/src/_shared/mailLang.ts).
 */

/** Języki, w których istnieją maile do gości wydarzeń. */
export const MAIL_LANGS = ['pl', 'en', 'it', 'ko', 'zh'] as const;
export type MailLang = (typeof MAIL_LANGS)[number];

const isMailLang = (v: unknown): v is MailLang => typeof v === 'string' && (MAIL_LANGS as readonly string[]).includes(v);

/** „zh-Hans”, „EN-gb”, „ it ” → kod dwuliterowy; nieznany / pusty → null. */
export function cleanMailLang(v: unknown): MailLang | null {
  if (typeof v !== 'string') return null;
  const l = v.trim().slice(0, 2).toLowerCase();
  return isMailLang(l) ? l : null;
}

/**
 * Język maila dla `locale` zgłoszenia: znany język → ten język; inny niepusty → angielski;
 * brak `locale` (stare zgłoszenia, wpisy organizatora) → polski.
 */
export function mailLangOf(locale: string | undefined | null): MailLang {
  const l = cleanMailLang(locale);
  if (l) return l;
  return locale ? 'en' : 'pl';
}

/**
 * Domyślny język wydarzenia dla maili wysyłanych przez organizatora: polski, jeśli event ma polski
 * (albo nie ma listy języków) — dotychczasowe zachowanie; event bez polskiego → jego pierwszy znany język.
 */
export function eventDefaultMailLang(pageLocales: unknown): MailLang {
  const list = Array.isArray(pageLocales) ? pageLocales.map(cleanMailLang).filter((l): l is MailLang => !!l) : [];
  if (list.length === 0 || list.includes('pl')) return 'pl';
  return list[0];
}

/**
 * Język maila z zaproszeniem: język zapisany przy zaproszeniu (wybór w panelu / język zapraszającego gościa),
 * a gdy go nie ma — domyślny język wydarzenia.
 */
export function invitationMailLang(invitationLocale: unknown, pageLocales: unknown): MailLang {
  return cleanMailLang(invitationLocale) ?? eventDefaultMailLang(pageLocales);
}

/**
 * Język zaproszenia wysyłanego przez uczestnika („Zaproś gościa”): język, w którym zapraszający ma otwartą
 * stronę (`requested`) → język jego zgłoszenia → domyślny język wydarzenia.
 */
export function guestInviteLang(requested: unknown, inviterLocale: unknown, pageLocales: unknown): MailLang {
  return cleanMailLang(requested) ?? cleanMailLang(inviterLocale) ?? eventDefaultMailLang(pageLocales);
}

/**
 * Dopisuje `lang=<język>` do linku z maila, żeby strona otworzyła się w języku zaproszenia.
 * Polski bez jawnie zapisanego języka → link bez zmian (dotychczasowe linki polskich eventów).
 */
export function withLangParam(link: string, lang: unknown, explicit = true): string {
  const l = cleanMailLang(lang);
  if (!link || !l || (!explicit && l === 'pl')) return link;
  if (/[?&]lang=/.test(link)) return link;
  const [base, hash = ''] = link.split('#');
  return `${base}${base.includes('?') ? '&' : '?'}lang=${l}${hash ? `#${hash}` : ''}`;
}

/** Tekst z mapy językowej (tytuł, miejsce): język → EN → PL → IT → pierwszy; polski: PL → EN → IT → pierwszy. */
export function pickMailText(value: unknown, lang: MailLang, fallback = ''): string {
  if (typeof value === 'string') return value || fallback;
  const m = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const order = lang === 'pl' ? ['pl', 'en', 'it'] : [lang, 'en', 'pl', 'it'];
  for (const k of [...order, ...Object.keys(m)]) {
    const v = m[k];
    if (typeof v === 'string' && v.trim()) return v;
  }
  return fallback;
}
