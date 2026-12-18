/**
 * „Strona wydarzenia” (landing page eventu pod `/r/<slug>`) — czyste funkcje wspólne dla API, panelu i strony.
 *
 * Model: lista GOTOWYCH SEKCJI (typ, widoczność, teksty w pięciu językach, odwołania do zdjęć).
 * Konfiguracja siedzi w osobnej tabeli `EventLanding` (nie w `pricingConfig` ani na stronie serii) i ma
 * własny numer wersji `rev` — zapis ze starej karty panelu dostaje 409 zamiast nadpisać nowszą treść.
 *
 * Sekcje „z systemu” (cennik, harmonogram wpłat, wykładowcy) NIE przechowują cen, rat ani osób:
 * strona liczy je na żywo z cennika eventu (`landingPriceTable`, `landingSchedule`) i z gości eventu.
 *
 * Plik bez importów wykonywalnych (testy `node --test` na samych .ts) — silnik wyceny jest
 * przekazywany jako argument (`LandingEngine`).
 */

import type { PricingConfig, PriceInput, PriceResult, PriceLevelInfo } from './pricing';
import type { PaymentPlan } from './paymentPlan';

export const LANDING_LANGS = ['pl', 'en', 'it', 'ko', 'zh'] as const;
export type LandingLang = (typeof LANDING_LANGS)[number];
/** Tekst wielojęzyczny sekcji: tylko niepuste wersje. */
export type LText = Partial<Record<LandingLang, string>>;

export const LANDING_SECTION_TYPES = [
  'hero', 'about', 'speakers', 'venue', 'pricing', 'family', 'travel', 'schedule', 'faq', 'note', 'contact', 'cta',
] as const;
export type LandingSectionType = (typeof LANDING_SECTION_TYPES)[number];

/** Sekcje, których dane liczbowe / osobowe pochodzą z systemu (w panelu: tylko nagłówki, wstęp, widoczność). */
export const LANDING_SYSTEM_SECTIONS: readonly LandingSectionType[] = ['pricing', 'schedule', 'speakers'];

export interface LandingImage {
  /** adres zdjęcia: ścieżka statyczna (`/events/…/plik.jpg`) albo `https://…` */
  src: string;
  alt?: LText;
  caption?: LText;
  /** wymiary pliku w pikselach — rezerwują miejsce (brak przesunięć układu) */
  w?: number;
  h?: number;
  /** kadr: wartość CSS `object-position`, np. `center 30%` */
  pos?: string;
}
export interface LandingList { title?: LText; items: LText[] }
export interface LandingFact { value: LText; label?: LText }
export interface LandingFaqItem { q: LText; a: LText }
export interface LandingPerson { name: LText; bio?: LText; photo?: string }

export interface LandingSection {
  id: string;
  type: LandingSectionType;
  visible: boolean;
  /** mały nadtytuł nad nagłówkiem */
  kicker?: LText;
  title?: LText;
  /** wstęp (jeden akapit) */
  lead?: LText;
  /** treść: akapity oddzielone pustą linią */
  body?: LText;
  /** dopisek drobnym drukiem */
  note?: LText;
  image?: LandingImage;
  gallery?: LandingImage[];
  lists?: LandingList[];
  facts?: LandingFact[];
  faq?: LandingFaqItem[];
  /** „Wykładowcy”: lista ZAPASOWA — pokazywana tylko, gdy event nie ma własnych gości specjalnych */
  people?: LandingPerson[];
  /** hero: własny tekst daty / miejsca (puste = data i miejsce eventu z systemu) */
  dateText?: LText;
  placeText?: LText;
  /** hero: odliczanie do startu zapisów (domyślnie tak) */
  showCountdown?: boolean;
  /** hero: licznik wolnych miejsc po otwarciu zapisów (domyślnie nie) */
  showSpots?: boolean;
  /** dojazd */
  address?: LText;
  mapUrl?: string;
  /** kontakt */
  email?: string;
  buttonLabel?: LText;
}

/**
 * „Podgląd linku” (WhatsApp, Messenger, Facebook…) i meta strony: tytuł, opis, obraz (zalecane 1200 × 630 px, JPEG,
 * do ok. 300 kB) oraz język podglądu (`lang`; puste = pierwszy język eventu). Patrz `linkPreview.ts`.
 */
export interface LandingSeo { title?: LText; description?: LText; image?: string; lang?: LandingLang }
export interface LandingConfig { version: 1; sections: LandingSection[]; seo?: LandingSeo }

/** Pola treści dozwolone w sekcji danego typu (normalizacja wycina pozostałe; panel pokazuje tylko te). */
export const LANDING_FIELDS: Record<LandingSectionType, readonly string[]> = {
  hero: ['kicker', 'title', 'lead', 'image', 'dateText', 'placeText', 'showCountdown', 'showSpots', 'buttonLabel'],
  about: ['kicker', 'title', 'lead', 'body', 'image', 'facts', 'lists'],
  speakers: ['kicker', 'title', 'lead', 'note', 'people'],
  venue: ['kicker', 'title', 'lead', 'body', 'gallery', 'lists'],
  pricing: ['kicker', 'title', 'lead', 'note', 'lists'],
  family: ['kicker', 'title', 'lead', 'body', 'image', 'lists'],
  travel: ['kicker', 'title', 'lead', 'address', 'mapUrl', 'lists', 'image'],
  schedule: ['kicker', 'title', 'lead', 'note', 'lists'],
  faq: ['kicker', 'title', 'lead', 'faq'],
  note: ['kicker', 'title', 'body', 'image'],
  contact: ['kicker', 'title', 'lead', 'email'],
  cta: ['kicker', 'title', 'lead', 'buttonLabel'],
};

/** Nazwy sekcji w panelu (po polsku). */
export const LANDING_SECTION_LABELS: Record<LandingSectionType, string> = {
  hero: 'Nagłówek (hero)',
  about: 'O wydarzeniu',
  speakers: 'Wykładowcy',
  venue: 'Ośrodek i galeria',
  pricing: 'Zakwaterowanie i cennik',
  family: 'Rodziny i diety',
  travel: 'Dojazd',
  schedule: 'Harmonogram wpłat',
  faq: 'Pytania i odpowiedzi (FAQ)',
  note: 'Informacja (blok tekstu)',
  contact: 'Kontakt',
  cta: 'Wezwanie do zapisu',
};

export const LANDING_LIMITS = { sections: 30, gallery: 40, lists: 8, listItems: 30, facts: 8, faq: 40, people: 30, short: 300, long: 6000, bytes: 400_000 } as const;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** Tekst bez znaków sterujących (poza nową linią), przycięty i ograniczony długością. */
function cleanStr(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, '').trim().slice(0, max);
}

/** Mapa językowa: tylko pięć znanych języków i niepuste teksty; zwykły tekst → `{ pl }`. */
export function cleanLText(v: unknown, max: number = LANDING_LIMITS.long): LText | undefined {
  if (typeof v === 'string') {
    const s = cleanStr(v, max);
    return s ? { pl: s } : undefined;
  }
  if (!isObj(v)) return undefined;
  const out: LText = {};
  for (const l of LANDING_LANGS) {
    const s = cleanStr(v[l], max);
    if (s) out[l] = s;
  }
  return Object.keys(out).length ? out : undefined;
}

/** Tekst w języku gościa z zapasem: język → EN → PL → pierwszy dostępny. */
export function pickLandingText(t: LText | string | null | undefined, lang: string | null | undefined): string {
  if (t == null) return '';
  if (typeof t === 'string') return t;
  const l = String(lang ?? 'pl').slice(0, 2).toLowerCase() as LandingLang;
  for (const k of [l, 'en', 'pl'] as LandingLang[]) {
    const v = t[k];
    if (typeof v === 'string' && v.trim()) return v;
  }
  for (const k of LANDING_LANGS) {
    const v = t[k];
    if (typeof v === 'string' && v.trim()) return v;
  }
  return '';
}

/** Adres zdjęcia: ścieżka statyczna strony (`/…`, bez `//`) albo `https://…`. */
export function isLandingImageSrc(v: unknown): boolean {
  if (typeof v !== 'string' || v.length > 600) return false;
  if (/^\/(?!\/)[A-Za-z0-9/_\-.%~]+$/.test(v)) return !v.includes('..');
  return /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9/_\-.%~+,;=:@!$&'()*?#]*)?$/.test(v);
}

const isHttpsUrl = (v: unknown): boolean => typeof v === 'string' && v.length <= 600 && /^https:\/\/[^\s"'<>\\]+$/.test(v);
const isEmail = (v: unknown): boolean => typeof v === 'string' && v.length <= 200 && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']{2,}$/.test(v);

function cleanImage(v: unknown, problems: string[], where: string): LandingImage | undefined {
  if (!isObj(v)) return undefined;
  const src = typeof v.src === 'string' ? v.src.trim() : '';
  if (!src) return undefined;
  if (!isLandingImageSrc(src)) {
    problems.push(`${where}: adres zdjęcia musi zaczynać się od „/” albo „https://” (pominięto „${src.slice(0, 60)}”).`);
    return undefined;
  }
  const dim = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 1 && n <= 20000 ? Math.round(n) : undefined);
  const out: LandingImage = { src };
  const alt = cleanLText(v.alt, LANDING_LIMITS.short);
  const caption = cleanLText(v.caption, LANDING_LIMITS.short);
  if (alt) out.alt = alt;
  if (caption) out.caption = caption;
  const w = dim(v.w);
  const h = dim(v.h);
  if (w && h) { out.w = w; out.h = h; }
  if (typeof v.pos === 'string' && /^[a-z0-9% .-]{1,30}$/i.test(v.pos.trim())) out.pos = v.pos.trim().toLowerCase();
  return out;
}

function cleanSection(raw: unknown, index: number, usedIds: Set<string>, problems: string[]): LandingSection | null {
  if (!isObj(raw)) {
    problems.push(`Sekcja ${index + 1}: nieprawidłowy zapis (pominięto).`);
    return null;
  }
  const type = raw.type as LandingSectionType;
  if (!(LANDING_SECTION_TYPES as readonly string[]).includes(String(type))) {
    problems.push(`Sekcja ${index + 1}: nieznany typ „${String(raw.type).slice(0, 30)}” (pominięto).`);
    return null;
  }
  const where = `Sekcja „${LANDING_SECTION_LABELS[type]}”`;
  let id = typeof raw.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(raw.id) ? raw.id : '';
  if (!id || usedIds.has(id)) {
    let n = 1;
    do { id = n === 1 ? type : `${type}-${n}`; n += 1; } while (usedIds.has(id));
  }
  usedIds.add(id);
  const out: LandingSection = { id, type, visible: raw.visible !== false };
  const allowed = LANDING_FIELDS[type];
  const has = (k: string) => allowed.includes(k) && raw[k] !== undefined && raw[k] !== null;

  for (const k of ['kicker', 'title', 'dateText', 'placeText', 'buttonLabel', 'address'] as const) {
    if (has(k)) { const t = cleanLText(raw[k], LANDING_LIMITS.short); if (t) out[k] = t; }
  }
  for (const k of ['lead', 'body', 'note'] as const) {
    if (has(k)) { const t = cleanLText(raw[k]); if (t) out[k] = t; }
  }
  if (has('image')) { const im = cleanImage(raw.image, problems, where); if (im) out.image = im; }
  if (has('gallery') && Array.isArray(raw.gallery)) {
    const g = raw.gallery.slice(0, LANDING_LIMITS.gallery).map((x) => cleanImage(x, problems, where)).filter((x): x is LandingImage => !!x);
    if (raw.gallery.length > LANDING_LIMITS.gallery) problems.push(`${where}: najwyżej ${LANDING_LIMITS.gallery} zdjęć w galerii (resztę pominięto).`);
    if (g.length) out.gallery = g;
  }
  if (has('lists') && Array.isArray(raw.lists)) {
    const lists: LandingList[] = [];
    for (const l of raw.lists.slice(0, LANDING_LIMITS.lists)) {
      if (!isObj(l)) continue;
      const items = (Array.isArray(l.items) ? l.items : []).slice(0, LANDING_LIMITS.listItems).map((x) => cleanLText(x)).filter((x): x is LText => !!x);
      const title = cleanLText(l.title, LANDING_LIMITS.short);
      if (items.length || title) lists.push({ ...(title ? { title } : {}), items });
    }
    if (lists.length) out.lists = lists;
  }
  if (has('facts') && Array.isArray(raw.facts)) {
    const facts: LandingFact[] = [];
    for (const f of raw.facts.slice(0, LANDING_LIMITS.facts)) {
      if (!isObj(f)) continue;
      const value = cleanLText(f.value, LANDING_LIMITS.short);
      const label = cleanLText(f.label, LANDING_LIMITS.short);
      if (value) facts.push({ value, ...(label ? { label } : {}) });
    }
    if (facts.length) out.facts = facts;
  }
  if (has('faq') && Array.isArray(raw.faq)) {
    const faq: LandingFaqItem[] = [];
    for (const f of raw.faq.slice(0, LANDING_LIMITS.faq)) {
      if (!isObj(f)) continue;
      const q = cleanLText(f.q, LANDING_LIMITS.short);
      const a = cleanLText(f.a);
      if (q && a) faq.push({ q, a });
    }
    if (faq.length) out.faq = faq;
  }
  if (has('people') && Array.isArray(raw.people)) {
    const people: LandingPerson[] = [];
    for (const p of raw.people.slice(0, LANDING_LIMITS.people)) {
      if (!isObj(p)) continue;
      const name = cleanLText(p.name, LANDING_LIMITS.short);
      if (!name) continue;
      const bio = cleanLText(p.bio);
      const photo = typeof p.photo === 'string' ? p.photo.trim() : '';
      if (photo && !isLandingImageSrc(photo)) problems.push(`${where}: adres zdjęcia osoby musi zaczynać się od „/” albo „https://” (pominięto).`);
      people.push({ name, ...(bio ? { bio } : {}), ...(photo && isLandingImageSrc(photo) ? { photo } : {}) });
    }
    if (people.length) out.people = people;
  }
  if (has('showCountdown')) out.showCountdown = raw.showCountdown !== false;
  if (has('showSpots')) out.showSpots = raw.showSpots === true;
  if (has('mapUrl')) {
    const u = typeof raw.mapUrl === 'string' ? raw.mapUrl.trim() : '';
    if (u && isHttpsUrl(u)) out.mapUrl = u;
    else if (u) problems.push(`${where}: link do mapy musi zaczynać się od „https://” (pominięto).`);
  }
  if (has('email')) {
    const e = typeof raw.email === 'string' ? raw.email.trim() : '';
    if (e && isEmail(e)) out.email = e;
    else if (e) problems.push(`${where}: nieprawidłowy adres e-mail (pominięto).`);
  }
  return out;
}

/**
 * Porządkuje konfigurację landingu z dowolnego wejścia (formularz panelu, import JSON, baza):
 * znane typy sekcji, dozwolone pola, pięć języków, bezpieczne adresy zdjęć i linków, limity.
 * `problems` — lista uwag po polsku (co pominięto); pusta = wejście było poprawne.
 * Przyjmuje też plik eksportu `{ kind: 'icpe-landing', landing: {…} }`.
 */
export function normalizeLandingConfig(raw: unknown): { config: LandingConfig; problems: string[] } {
  const problems: string[] = [];
  let src: unknown = raw;
  if (isObj(src) && src.kind === 'icpe-landing' && isObj(src.landing)) src = src.landing;
  if (!isObj(src) || !Array.isArray(src.sections)) {
    if (raw != null) problems.push('Brak listy sekcji („sections”).');
    return { config: { version: 1, sections: [] }, problems };
  }
  const usedIds = new Set<string>();
  const sections: LandingSection[] = [];
  if (src.sections.length > LANDING_LIMITS.sections) problems.push(`Najwyżej ${LANDING_LIMITS.sections} sekcji (resztę pominięto).`);
  src.sections.slice(0, LANDING_LIMITS.sections).forEach((s, i) => {
    const c = cleanSection(s, i, usedIds, problems);
    if (c) sections.push(c);
  });
  const config: LandingConfig = { version: 1, sections };
  if (isObj(src.seo)) {
    const seo: LandingSeo = {};
    const title = cleanLText(src.seo.title, LANDING_LIMITS.short);
    const description = cleanLText(src.seo.description, LANDING_LIMITS.short);
    if (title) seo.title = title;
    if (description) seo.description = description;
    if (typeof src.seo.image === 'string' && isLandingImageSrc(src.seo.image.trim())) seo.image = src.seo.image.trim();
    if (typeof src.seo.lang === 'string' && (LANDING_LANGS as readonly string[]).includes(src.seo.lang)) seo.lang = src.seo.lang as LandingLang;
    if (Object.keys(seo).length) config.seo = seo;
  }
  return { config, problems };
}

/** Czy wejście po normalizacji jest identyczne (nic nie pominięto ani nie poprawiono). */
export function landingProblems(raw: unknown): string[] {
  return normalizeLandingConfig(raw).problems;
}

/** Wersja publiczna: tylko sekcje widoczne (ukryte nie wychodzą poza panel). */
export function publicLandingConfig(config: LandingConfig | null | undefined): LandingConfig {
  const c = normalizeLandingConfig(config).config;
  return { ...c, sections: c.sections.filter((s) => s.visible) };
}

/** Plik eksportu (do skopiowania landingu między eventami). */
export function landingExport(config: LandingConfig, meta?: { slug?: string; exportedAt?: string }): Obj {
  return { kind: 'icpe-landing', version: 1, ...(meta?.slug ? { slug: meta.slug } : {}), ...(meta?.exportedAt ? { exportedAt: meta.exportedAt } : {}), landing: normalizeLandingConfig(config).config };
}

/** Wszystkie teksty wielojęzyczne sekcji (do znacznika brakujących tłumaczeń). */
export function landingTexts(section: LandingSection): LText[] {
  const out: LText[] = [];
  const add = (t?: LText) => { if (t && Object.keys(t).length) out.push(t); };
  for (const k of ['kicker', 'title', 'lead', 'body', 'note', 'dateText', 'placeText', 'buttonLabel', 'address'] as const) add(section[k]);
  const img = (i?: LandingImage) => { add(i?.alt); add(i?.caption); };
  img(section.image);
  (section.gallery ?? []).forEach(img);
  for (const l of section.lists ?? []) { add(l.title); l.items.forEach(add); }
  for (const f of section.facts ?? []) { add(f.value); add(f.label); }
  for (const f of section.faq ?? []) { add(f.q); add(f.a); }
  for (const p of section.people ?? []) { add(p.name); add(p.bio); }
  return out;
}

/** Ile tekstów sekcji nie ma wersji w danym języku (0 = komplet). */
export function missingTranslations(section: LandingSection, langs: readonly string[]): Record<string, number> {
  const texts = landingTexts(section);
  const out: Record<string, number> = {};
  for (const l of langs) out[l] = texts.filter((t) => !(typeof t[l as LandingLang] === 'string' && t[l as LandingLang]!.trim())).length;
  return out;
}

/** Suma braków w całym landingu (tylko sekcje widoczne, gdy `visibleOnly`). */
export function missingTranslationsTotal(config: LandingConfig, langs: readonly string[], visibleOnly = true): Record<string, number> {
  const out: Record<string, number> = {};
  for (const l of langs) out[l] = 0;
  for (const s of config.sections) {
    if (visibleOnly && !s.visible) continue;
    const m = missingTranslations(s, langs);
    for (const l of langs) out[l] += m[l] ?? 0;
  }
  return out;
}

// ── Przycisk zapisu: JEDNO miejsce, które wybiera cel ───────────────────────────────────────

export type LandingCta =
  /** zapisy jeszcze nie ruszyły → odliczanie + lista zainteresowanych */
  | { kind: 'countdown'; opensAt: string }
  /** zapisy otwarte → formularz; `full` = limit miejsc osiągnięty przy limicie MIĘKKIM (zapisy działają dalej) */
  | { kind: 'register'; full: boolean }
  /** twardy limit miejsc i komplet → formularz zapisu na listę oczekujących („Komplet — zapisz się na listę oczekujących”) */
  | { kind: 'waitlist' }
  /** event zamknięty / szkic → bez przycisku */
  | { kind: 'closed' };

/**
 * Cel przycisku „Zarejestruj się” na landingu — te same warunki, którymi kieruje się lejek i API:
 * status `OPEN` + minął `registrationOpensAt`. Limit MIĘKKI niczego nie blokuje (`register { full }`).
 *
 * Twardy limit (od 18.12.2026, `EventInstance.hardCapacity`): przy komplecie cel to `{ kind: 'waitlist' }` —
 * formularz zapisu na listę oczekujących. Strona ma jedno miejsce (`CtaButton`), które rysuje przycisk wg `kind`.
 */
export function landingCta(input: {
  status?: string | null;
  registrationOpensAt?: string | null;
  capacity?: number | null;
  registeredCount?: number | null;
  /** twardy limit miejsc (pole wyboru w „Edytuj event”); brak / false = limit miękki, zachowanie jak dotąd */
  hardCapacity?: boolean | null;
  /** miejsca zarezerwowane dla zaproszonych z listy oczekujących (liczą się do twardego limitu) */
  spotsReserved?: number | null;
  now?: number;
}): LandingCta {
  if (input.status !== 'OPEN') return { kind: 'closed' };
  const now = input.now ?? Date.now();
  const opens = input.registrationOpensAt ? new Date(input.registrationOpensAt).getTime() : NaN;
  if (Number.isFinite(opens) && opens > now) return { kind: 'countdown', opensAt: String(input.registrationOpensAt) };
  const cap = Number(input.capacity) || 0;
  const taken = Number(input.registeredCount) || 0;
  // Twardy limit (ta sama reguła co `capacityState` w capacity.ts): zajęte + zarezerwowane dla zaproszonych ≥ limit
  // → serwer odmawia zapisów (409 EVENT_FULL), więc przycisk prowadzi do listy oczekujących.
  if (cap > 0 && input.hardCapacity === true && taken + Math.max(0, Number(input.spotsReserved) || 0) >= cap) return { kind: 'waitlist' };
  return { kind: 'register', full: cap > 0 && taken >= cap };
}

// ── Sekcje „z systemu”: cennik i harmonogram ────────────────────────────────────────────────

/** Silnik wyceny przekazywany z zewnątrz (plik nie ma importów wykonywalnych). */
export interface LandingEngine {
  computePrice: (input: PriceInput, config: PricingConfig) => PriceResult;
  pricingAt: <T extends PricingConfig | null | undefined>(config: T, date?: string) => T;
  pricingFor: <T extends PricingConfig | null | undefined>(config: T, currency: unknown) => T;
  priceLevels: (config: PricingConfig | null | undefined, date?: string) => PriceLevelInfo[];
}

export interface LandingPriceLevel {
  id: string;
  name: string | Record<string, string> | undefined;
  from: string | null;
  until: string | null;
  active: boolean;
}

export interface LandingPriceRow {
  roomId: string;
  name: string | Record<string, string>;
  cap: number;
  /**
   * 'person' — cena końcowa za jedną osobę dorosłą za cały pobyt;
   * 'group'  — cena końcowa za komplet osób w pokoju liczonym „za pokój” (`people` dorosłych);
   * 'whole'  — duży obiekt liczony „za pokój” (domek): `prices` = sam obiekt, `extraPerPerson` = dopłata od osoby.
   */
  mode: 'person' | 'group' | 'whole';
  people: number;
  /** cena per poziom cen (w kolejności `levels`) */
  prices: number[];
  extraPerPerson?: number[];
  /** limit puli publicznej (limit − rezerwa); brak = bez limitu */
  stock?: number;
  depositPct?: number;
}

export interface LandingChildRow {
  /** wiek od (włącznie) */
  fromAge: number;
  /** wiek do (wyłącznie) */
  ltAge: number;
  prices: number[];
  free: boolean;
}

export interface LandingPriceTable {
  currency: string;
  free: boolean;
  nights: number;
  levels: LandingPriceLevel[];
  rows: LandingPriceRow[];
  /** event bez pokoi albo z noclegiem opcjonalnym: cena osoby bez noclegu per poziom */
  noRoomPrices?: number[];
  /** progi wiekowe dzieci — ceny w najtańszym typie liczonym od osoby (`childRoomId`) */
  children: LandingChildRow[];
  /** od jakiego wieku cena jak dla dorosłego (najwyższy próg) */
  adultFromAge: number | null;
  childRoomId: string | null;
  /** cena dorosłego w `childRoomId` per poziom (wiersz porównawczy tabeli dzieci) */
  adultPrices: number[];
  /** najniższa cena za osobę dorosłą na poziomie obowiązującym dziś (pasek „od …”) */
  fromPrice: number | null;
}

const ADULT = { type: 'adult' as const, age: 30 };
const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Tabela cen landingu: ceny KOŃCOWE za cały pobyt per typ zakwaterowania i poziom cen, w wybranej walucie.
 * Każda kwota to wynik `computePrice` na cenniku eventu (`pricingFor` → `pricingAt`) — nic nie jest wpisywane ręcznie.
 */
export function landingPriceTable(raw: PricingConfig | null | undefined, currency: unknown, engine: LandingEngine, date?: string): LandingPriceTable | null {
  if (!raw) return null;
  const cfg = engine.pricingFor(raw, currency) as PricingConfig;
  const cur = String(cfg.currency ?? 'PLN');
  if (cfg.free) return { currency: cur, free: true, nights: cfg.nights ?? 0, levels: [], rows: [], children: [], adultFromAge: null, childRoomId: null, adultPrices: [], fromPrice: null };
  const lv = engine.priceLevels(cfg, date);
  const levels: LandingPriceLevel[] = lv.length
    ? lv.map((l) => ({ id: l.id, name: l.name, from: l.from, until: l.until, active: l.active }))
    : [{ id: 'base', name: cfg.baseTierName, from: null, until: null, active: true }];
  // Cennik każdego poziomu: ceny bazowe (przed pierwszą datą) albo poziom z jego pierwszego dnia.
  const cfgs = levels.map((l) => (l.from ? engine.pricingAt(cfg, l.from) : ({ ...cfg, priceTiers: [] } as PricingConfig)));
  const activeIdx = Math.max(0, levels.findIndex((l) => l.active));
  const hasStay = (cfg.nights ?? 0) > 0 && (cfg.rooms ?? []).length > 0;
  const rooms = hasStay ? cfg.rooms : [];
  const quote = (c: PricingConfig, roomId: string, people: Array<{ type: 'adult' | 'child'; age: number }>) =>
    engine.computePrice({ rooms: [{ roomId, participants: people }] }, c);

  const rows: LandingPriceRow[] = rooms.map((room) => {
    const perRoom = room.priceUnit === 'room';
    const cap = Math.max(1, Math.floor(Number(room.cap) || 1));
    const stockTotal = Math.max(0, (Number(room.stock) || 0) - (Number(room.reserved) || 0));
    const base = {
      roomId: String(room.id), name: room.name, cap,
      ...(Number(room.stock) > 0 ? { stock: stockTotal } : {}),
      ...(Number(room.depositPct) > 0 ? { depositPct: Number(room.depositPct) } : {}),
    };
    if (!perRoom || cap === 1) {
      return { ...base, mode: 'person' as const, people: 1, prices: cfgs.map((c) => r2(quote(c, room.id, [ADULT]).total)) };
    }
    if (cap <= 4) {
      const people = Array.from({ length: cap }, () => ADULT);
      return { ...base, mode: 'group' as const, people: cap, prices: cfgs.map((c) => r2(quote(c, room.id, people).total)) };
    }
    const one = cfgs.map((c) => quote(c, room.id, [ADULT]));
    return { ...base, mode: 'whole' as const, people: cap, prices: one.map((q) => r2(q.accommodation)), extraPerPerson: one.map((q) => r2(q.total - q.accommodation)) };
  });

  const noRoom = (c: PricingConfig, p: { type: 'adult' | 'child'; age: number }) => r2(engine.computePrice({ rooms: [], withoutRoom: [p] }, c).total);
  const showNoRoom = !hasStay || !!cfg.accommodationOptional;
  const noRoomPrices = showNoRoom ? cfgs.map((c) => noRoom(c, ADULT)) : undefined;

  // Dzieci: ceny w najtańszym typie liczonym od osoby (na poziomie obowiązującym dziś); bez pokoi — cena bez noclegu.
  const personRows = rows.filter((r) => r.mode === 'person');
  const childRoom = personRows.length ? personRows.reduce((a, b) => (b.prices[activeIdx] < a.prices[activeIdx] ? b : a)) : null;
  const priceOf = (c: PricingConfig, p: { type: 'adult' | 'child'; age: number }) => (childRoom ? r2(quote(c, childRoom.roomId, [p]).total) : noRoom(c, p));
  const canShowChildren = !!childRoom || showNoRoom;
  const brackets = [...(cfg.childBrackets ?? [])].filter((b) => b && Number.isFinite(Number(b.ltAge)) && Number(b.ltAge) > 0).sort((a, b) => a.ltAge - b.ltAge);
  const children: LandingChildRow[] = [];
  const adultPrices = canShowChildren ? cfgs.map((c) => priceOf(c, ADULT)) : [];
  if (canShowChildren) {
    let fromAge = 0;
    for (const b of brackets) {
      const prices = cfgs.map((c) => priceOf(c, { type: 'child', age: Math.max(fromAge, b.ltAge - 1) }));
      children.push({ fromAge, ltAge: b.ltAge, prices, free: prices.every((p) => p === 0) });
      fromAge = b.ltAge;
    }
  }
  // Progi, które nic nie zmieniają (cena jak dla dorosłego), nie są osobnym wierszem.
  while (children.length && children[children.length - 1].prices.every((p, i) => p === adultPrices[i])) children.pop();

  // Cena „od”: jak `priceLevels` na stronie startowej — najtańsze miejsce liczone OD OSOBY; dopiero gdy
  // takich typów nie ma, komplet pokoju „za pokój” podzielony na osoby. Osoba bez noclegu też się liczy.
  let perPerson: number[] = rows.filter((r) => r.mode === 'person').map((r) => r.prices[activeIdx]);
  if (!perPerson.length) perPerson = rows.filter((r) => r.mode === 'group').map((r) => r2(r.prices[activeIdx] / r.people));
  if (noRoomPrices) perPerson.push(noRoomPrices[activeIdx]);
  return {
    currency: cur,
    free: false,
    nights: cfg.nights ?? 0,
    levels,
    rows,
    ...(noRoomPrices ? { noRoomPrices } : {}),
    children,
    adultFromAge: children.length ? children[children.length - 1].ltAge : null,
    childRoomId: childRoom ? childRoom.roomId : null,
    adultPrices,
    fromPrice: perPerson.length ? Math.min(...perPerson) : null,
  };
}

export interface LandingScheduleItem {
  id: string;
  /** nazwa raty jak wpisał organizator (tłumaczenie: `planLabel`) */
  label: string;
  /** część kwoty w % (ostatnia rata = reszta do 100%) */
  pct: number;
  /** 'registration' albo termin `YYYY-MM-DD` */
  due: string;
}

export interface LandingSchedule {
  items: LandingScheduleItem[];
  /** typy zakwaterowania z wyższym zadatkiem: % → id typów */
  higherDeposits: Array<{ pct: number; roomIds: string[] }>;
}

/** Harmonogram wpłat do pokazania na landingu — z planu rat eventu (`pricingConfig.paymentPlan`). `null` = event bez planu. */
export function landingSchedule(config: Pick<PricingConfig, 'paymentPlan' | 'rooms' | 'free'> | null | undefined): LandingSchedule | null {
  const plan = config?.paymentPlan as PaymentPlan | undefined;
  if (!config || config.free || !plan?.enabled || !Array.isArray(plan.installments) || plan.installments.length === 0) return null;
  const ISO = /^\d{4}-\d{2}-\d{2}$/;
  const list = plan.installments
    .map((i, idx) => ({
      id: String(i.id || `r${idx + 1}`),
      label: String(i.label ?? '').trim(),
      pct: Math.min(100, Math.max(0, Number(i.pct) || 0)),
      due: i.due === 'registration' || !ISO.test(String(i.due)) ? 'registration' : String(i.due),
    }))
    // kolejność jak w `normalizePaymentPlan`: „przy rejestracji” najpierw, potem wg terminu
    .sort((a, b) => (a.due === 'registration' ? (b.due === 'registration' ? 0 : -1) : b.due === 'registration' ? 1 : a.due.localeCompare(b.due)));
  let cum = 0;
  const items = list.map((i, idx) => {
    const last = idx === list.length - 1;
    const pct = last ? Math.max(0, 100 - cum) : Math.min(i.pct, 100 - cum);
    cum += pct;
    return { ...i, pct: Math.round(pct * 100) / 100 };
  });
  const first = items[0]?.due === 'registration' ? items[0].pct : 0;
  const byPct = new Map<number, string[]>();
  for (const r of config.rooms ?? []) {
    const p = Math.min(100, Math.max(0, Number(r.depositPct) || 0));
    if (p > first) byPct.set(p, [...(byPct.get(p) ?? []), String(r.id)]);
  }
  return { items, higherDeposits: [...byPct.entries()].sort((a, b) => a[0] - b[0]).map(([pct, roomIds]) => ({ pct, roomIds })) };
}
