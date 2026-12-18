/**
 * „Podgląd linku” wydarzenia w komunikatorach i mediach społecznościowych (WhatsApp, Messenger, iMessage,
 * Facebook, Telegram, LinkedIn, X) — czyste funkcje wspólne dla buildu frontu, panelu i API.
 *
 * Roboty komunikatorów NIE uruchamiają JavaScriptu, a aplikacja jest SPA z jednym `index.html`. Dlatego build
 * frontu (wtyczka `app/vite.linkPreviews.ts`) po `vite build` zapisuje dla każdego publicznego eventu plik
 * `dist/r/<slug>/index.html` = zbudowany `index.html` z podmienionymi znacznikami (`<title>`, opis, Open Graph,
 * `twitter:card`, `canonical`). Hosting statyczny serwuje istniejący plik przed regułą SPA, więc robot dostaje
 * znaczniki eventu, a człowiek — tę samą aplikację co zawsze (te same skrypty, ścieżki bezwzględne).
 *
 * Ten plik liczy WYŁĄCZNIE treść (tytuł, opis, język, kolejność kandydatów na obraz, HTML znaczników) — bez
 * dostępu do sieci i dysku. Bez importów wykonywalnych (testy `node --test` na samych .ts).
 */

import type { LandingConfig, LandingSection, LText } from './landing';

export const LINK_PREVIEW_SITE_URL = 'https://rejestracja.icpemission.pl';
export const LINK_PREVIEW_SITE_NAME = 'ICPE Mission';
/** Obraz domyślny (1200 × 630) — plik `app/public/og-default.jpg`. */
export const LINK_PREVIEW_DEFAULT_IMAGE = '/og-default.jpg';
/** Zalecane parametry obrazu podglądu (WhatsApp bywa wybredny przy dużych plikach). */
export const LINK_PREVIEW_IMAGE_SPEC = { w: 1200, h: 630, maxBytes: 300_000 } as const;
export const LINK_PREVIEW_DESCRIPTION_MAX = 160;
/** Atrybut znaczników wpisanych statycznie do HTML — aplikacja usuwa je, gdy sama ustawia meta w języku gościa. */
export const LINK_PREVIEW_ATTR = 'data-lp-static';

export const LINK_PREVIEW_LANGS = ['pl', 'en', 'it', 'ko', 'zh'] as const;
export type LinkPreviewLang = (typeof LINK_PREVIEW_LANGS)[number];
const OG_LOCALE: Record<LinkPreviewLang, string> = { pl: 'pl_PL', en: 'en_GB', it: 'it_IT', ko: 'ko_KR', zh: 'zh_CN' };
const BCP47: Record<LinkPreviewLang, string> = { pl: 'pl-PL', en: 'en-GB', it: 'it-IT', ko: 'ko-KR', zh: 'zh-CN' };

/** Dane eventu potrzebne do podglądu — ten sam kształt co odpowiedź `GET /r/:slug/config` (+ `slug`). */
export interface LinkPreviewEvent {
  slug: string;
  title?: unknown;
  description?: unknown;
  startsAt?: string | Date | null;
  endsAt?: string | Date | null;
  location?: string | null;
  /** języki włączone w evencie, w kolejności ustawionej w panelu */
  locales?: unknown;
  /** `ONE_TIME` | `STANDALONE` (RSVP) | `INVITE` (na zaproszenie) */
  type?: string | null;
  status?: string | null;
  unlisted?: boolean | null;
  theme?: { heroImageUrl?: string | null } | null;
  /** publiczna wersja landingu (tylko gdy włączony) */
  landing?: (LandingConfig & { rev?: number }) | null;
}

export interface LinkPreviewImage { src: string; w?: number; h?: number; type?: string; alt?: string }

export interface LinkPreview {
  /** `null` = podgląd ogólny (strona główna / zapasowy `index.html`) */
  slug: string | null;
  lang: LinkPreviewLang;
  /** pozostałe języki strony (do `og:locale:alternate`) */
  altLangs: LinkPreviewLang[];
  title: string;
  description: string;
  /** adres kanoniczny (bezwzględny); pusty = bez `og:url` i `canonical` (zapasowy `index.html` obsługuje wiele adresów) */
  url: string;
  /** bezwzględny adres obrazu; pusty = bez obrazu */
  image: string;
  imageWidth?: number;
  imageHeight?: number;
  imageType?: string;
  imageAlt?: string;
  noindex?: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const isLang = (v: unknown): v is LinkPreviewLang => typeof v === 'string' && (LINK_PREVIEW_LANGS as readonly string[]).includes(v);

/** Tekst w jednej linii: bez znaków sterujących i znaczników HTML (`<b>`, `</p>`; samotny znak „<” zostaje), pojedyncze spacje. */
export function plainText(v: unknown): string {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return v.replace(/<\/?[A-Za-z][^<>]{0,200}>/g, ' ').replace(/[\u0000-\u001F\u007F\u2028\u2029]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Tekst z mapy językowej (albo zwykły tekst): język → EN → PL → pierwszy niepusty. */
export function pickPreviewText(t: unknown, lang: string): string {
  if (typeof t === 'string') return plainText(t);
  if (!isObj(t)) return '';
  for (const k of [lang, 'en', 'pl', ...LINK_PREVIEW_LANGS]) {
    const v = plainText(t[k]);
    if (v) return v;
  }
  for (const v of Object.values(t)) {
    const s = plainText(v);
    if (s) return s;
  }
  return '';
}

/** Skraca tekst do `max` znaków: na końcu zdania (gdy wypada w drugiej połowie), inaczej na granicy słowa z wielokropkiem. */
export function clipText(text: string, max: number): string {
  const s = plainText(text);
  const chars = Array.from(s);
  if (chars.length <= max) return s;
  const head = chars.slice(0, max).join('');
  let end = -1;
  for (const m of head.matchAll(/[.!?](?=\s|$)|[。！？]/gu)) end = (m.index ?? 0) + m[0].length;
  if (end >= 0 && Array.from(head.slice(0, end)).length >= max * 0.5) return head.slice(0, end);
  let cut = chars.slice(0, max - 1).join('');
  const sp = cut.lastIndexOf(' ');
  if (sp > max * 0.6) cut = cut.slice(0, sp);
  return `${cut.replace(/[\s.,;:·–—-]+$/u, '')}…`;
}

/** Kodowanie tekstu do treści i atrybutów HTML (cudzysłowy też). */
export function escapeHtml(v: string): string {
  return String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Slug, dla którego wolno utworzyć katalog `r/<slug>/` (litery łacińskie, cyfry, `-`, `_`; bez kropek i ukośników). */
export function isPreviewSlug(slug: unknown): slug is string {
  return typeof slug === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,98}[A-Za-z0-9])?$/.test(slug);
}

/**
 * Czy event dostaje własny podgląd. Zwraca powód pominięcia (po polsku) albo `null`.
 * Bez własnego podglądu: ukryte (`unlisted`, w tym testowe), RSVP, „na zaproszenie”, szkice, zamknięte i archiwalne.
 */
export function linkPreviewSkipReason(ev: LinkPreviewEvent | null | undefined): string | null {
  if (!ev || !isObj(ev)) return 'brak danych eventu';
  if (!isPreviewSlug(ev.slug)) return 'adres (slug) zawiera znaki spoza a–z, 0–9, „-”, „_”';
  if (ev.unlisted === true) return 'event ukryty';
  if (ev.type === 'STANDALONE') return 'event RSVP';
  if (ev.type === 'INVITE') return 'event na zaproszenie';
  if (ev.status != null && ev.status !== 'OPEN') return `status ${String(ev.status)}`;
  if (!pickPreviewText(ev.title, 'pl') && !pickPreviewText(heroOf(ev)?.title, 'pl')) return 'brak tytułu';
  return null;
}

function heroOf(ev: LinkPreviewEvent): LandingSection | null {
  const sections = ev.landing && Array.isArray(ev.landing.sections) ? ev.landing.sections : [];
  return sections.find((s) => s && s.type === 'hero' && s.visible !== false) ?? null;
}
function sectionOf(ev: LinkPreviewEvent, type: string): LandingSection | null {
  const sections = ev.landing && Array.isArray(ev.landing.sections) ? ev.landing.sections : [];
  return sections.find((s) => s && s.type === type && s.visible !== false) ?? null;
}

/** Języki eventu w kolejności z panelu (tylko znane); pusta lista = `['pl']`. */
export function linkPreviewEventLangs(locales: unknown): LinkPreviewLang[] {
  const out: LinkPreviewLang[] = [];
  if (Array.isArray(locales)) {
    for (const l of locales) {
      const k = typeof l === 'string' ? l.slice(0, 2).toLowerCase() : '';
      if (isLang(k) && !out.includes(k)) out.push(k);
    }
  }
  return out.length ? out : ['pl'];
}

/**
 * Język podglądu (robot nie ma języka): wybrany w panelu („Podgląd linku” ▸ „Język”, pole `landing.seo.lang`),
 * a gdy nie wybrano albo wybrany nie jest włączony w evencie — PIERWSZY język eventu.
 */
export function linkPreviewLang(ev: LinkPreviewEvent): LinkPreviewLang {
  const langs = linkPreviewEventLangs(ev.locales);
  const chosen: unknown = ev.landing?.seo?.lang;
  if (isLang(chosen) && langs.includes(chosen)) return chosen;
  return langs[0];
}

function dateParts(d: Date, lang: LinkPreviewLang): { day: string; month: string; year: string; full: string; key: string } {
  const fmt = new Intl.DateTimeFormat(BCP47[lang], { timeZone: 'Europe/Warsaw', day: 'numeric', month: 'long', year: 'numeric' });
  const parts = fmt.formatToParts(d);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  const key = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  return { day: get('day'), month: get('month'), year: get('year'), full: fmt.format(d), key };
}

/** Zakres dat eventu w języku podglądu, liczony w czasie polskim (np. „24–30 sierpnia 2027”). */
export function linkPreviewDateRange(startsAt: unknown, endsAt: unknown, lang: LinkPreviewLang): string {
  const toDate = (v: unknown): Date | null => {
    if (v == null || v === '') return null;
    const d = v instanceof Date ? v : new Date(String(v));
    return Number.isNaN(d.getTime()) ? null : d;
  };
  const s = toDate(startsAt);
  if (!s) return '';
  const e = toDate(endsAt) ?? s;
  try {
    const a = dateParts(s, lang);
    const b = dateParts(e, lang);
    if (a.key === b.key || e.getTime() < s.getTime()) return a.full;
    if (lang === 'ko' || lang === 'zh') return `${a.full} – ${b.full}`;
    if (a.year === b.year && a.month === b.month) return `${a.day}–${b.day} ${b.month} ${b.year}`;
    if (a.year === b.year) return `${a.day} ${a.month} – ${b.day} ${b.month} ${b.year}`;
    return `${a.full} – ${b.full}`;
  } catch {
    return '';
  }
}

/** Adres obrazu dopuszczalny w podglądzie: ścieżka strony (`/…`) albo `https://…`. */
export function isPreviewImageSrc(src: unknown): src is string {
  if (typeof src !== 'string') return false;
  const s = src.trim();
  if (!s || /[\s"'<>\\]/.test(s)) return false;
  return (s.startsWith('/') && !s.startsWith('//')) || /^https:\/\/[^/]+\/.+/i.test(s);
}

/** Bezwzględny adres https: ścieżka strony dostaje adres frontu. */
export function absolutePreviewUrl(src: string, siteUrl: string = LINK_PREVIEW_SITE_URL): string {
  const base = siteUrl.replace(/\/+$/, '');
  return src.startsWith('/') ? `${base}${src}` : src;
}

/**
 * Kandydaci na obraz podglądu, od najważniejszego:
 *  1. adres wpisany w panelu („Podgląd linku” ▸ „Obraz”, `landing.seo.image`) — o ile to INNY plik niż zdjęcie
 *     nagłówka (to samo zdjęcie nie jest osobnym wyborem: wtedy pierwszeństwo ma gotowy kadr z punktu 2),
 *  2. plik `/events/<slug>/og.jpg` (gotowy kadr 1200 × 630 w repozytorium, jeśli istnieje),
 *  3. zdjęcie nagłówka landingu (hero),
 *  4. zdjęcie nagłówka dotychczasowej strony zapisu (`theme.heroImageUrl`),
 *  5. obraz domyślny ICPE.
 * Build bierze PIERWSZY, który naprawdę istnieje (plik w buildzie / adres odpowiada obrazem).
 */
export function linkPreviewImageCandidates(ev: LinkPreviewEvent, lang: LinkPreviewLang = linkPreviewLang(ev)): LinkPreviewImage[] {
  const out: LinkPreviewImage[] = [];
  const add = (im: LinkPreviewImage) => {
    const src = typeof im.src === 'string' ? im.src.trim() : '';
    if (isPreviewImageSrc(src) && !out.some((o) => o.src === src)) out.push({ ...im, src });
  };
  const hero = heroOf(ev);
  const seoImage = ev.landing?.seo?.image;
  const heroSrc = typeof hero?.image?.src === 'string' ? hero.image.src.trim() : '';
  if (typeof seoImage === 'string' && seoImage.trim() !== heroSrc) add({ src: seoImage });
  if (isPreviewSlug(ev.slug)) add({ src: `/events/${ev.slug}/og.jpg` });
  if (hero?.image?.src) {
    const w = Number(hero.image.w);
    const h = Number(hero.image.h);
    add({ src: hero.image.src, ...(w > 0 && h > 0 ? { w, h } : {}), alt: pickPreviewText(hero.image.alt, lang) || undefined });
  }
  const themeHero = ev.theme?.heroImageUrl;
  if (typeof themeHero === 'string') add({ src: themeHero });
  add({ src: LINK_PREVIEW_DEFAULT_IMAGE, w: LINK_PREVIEW_IMAGE_SPEC.w, h: LINK_PREVIEW_IMAGE_SPEC.h, type: 'image/jpeg' });
  return out;
}

/** Tytuł podglądu: pole z panelu → tytuł nagłówka landingu → tytuł eventu. */
export function linkPreviewTitle(ev: LinkPreviewEvent, lang: LinkPreviewLang = linkPreviewLang(ev)): string {
  const own = pickOwn(ev.landing?.seo?.title, lang);
  return clipText(own || pickPreviewText(heroOf(ev)?.title, lang) || pickPreviewText(ev.title, lang), 110);
}

/** Tekst pola z panelu TYLKO w wybranym języku albo zapasowo EN / PL — pusty, gdy pola nie wypełniono. */
function pickOwn(t: LText | undefined | null, lang: LinkPreviewLang): string {
  return t && isObj(t) ? pickPreviewText(t, lang) : '';
}

/**
 * Opis podglądu (do ok. 160 znaków, bez cen): „data · miejsce. tekst”.
 *  - data i miejsce: własny tekst z nagłówka landingu, a gdy pusty — z eventu; dopisywane ZAWSZE na początku,
 *    chyba że tekst z panelu już je zawiera (wtedy nie są powtarzane),
 *  - tekst: pole z panelu („Podgląd linku” ▸ „Opis”), a gdy puste — hasło z nagłówka, potem wstęp „O wydarzeniu”,
 *    potem opis eventu.
 */
export function linkPreviewDescription(ev: LinkPreviewEvent, lang: LinkPreviewLang = linkPreviewLang(ev)): string {
  const own = pickOwn(ev.landing?.seo?.description, lang);
  const hero = heroOf(ev);
  const date = pickPreviewText(hero?.dateText, lang) || linkPreviewDateRange(ev.startsAt, ev.endsAt, lang);
  const place = pickPreviewText(hero?.placeText, lang) || plainText(ev.location ?? '');
  const lead = own || pickPreviewText(hero?.lead, lang) || pickPreviewText(sectionOf(ev, 'about')?.lead, lang) || pickPreviewText(ev.description, lang);
  const has = (part: string) => !!own && !!part && own.toLowerCase().includes(part.toLowerCase());
  const head = [has(date) ? '' : date, has(place) ? '' : place].filter(Boolean).join(' · ');
  const text = head && lead ? `${head}. ${lead}` : head || lead;
  return clipText(text, LINK_PREVIEW_DESCRIPTION_MAX);
}

/**
 * Podgląd eventu. `image` = obraz wybrany przez build spośród kandydatów (istniejący plik, znane wymiary);
 * bez niego brany jest pierwszy kandydat (podgląd w panelu).
 */
export function buildLinkPreview(ev: LinkPreviewEvent, opts: { siteUrl?: string; image?: LinkPreviewImage | null } = {}): LinkPreview {
  const siteUrl = (opts.siteUrl || LINK_PREVIEW_SITE_URL).replace(/\/+$/, '');
  const lang = linkPreviewLang(ev);
  const title = linkPreviewTitle(ev, lang);
  const image = opts.image === null ? null : opts.image ?? linkPreviewImageCandidates(ev, lang)[0] ?? null;
  const heroAlt = pickPreviewText(heroOf(ev)?.image?.alt, lang);
  return {
    slug: ev.slug,
    lang,
    altLangs: linkPreviewEventLangs(ev.locales).filter((l) => l !== lang),
    title,
    description: linkPreviewDescription(ev, lang),
    url: `${siteUrl}/r/${encodeURIComponent(ev.slug)}`,
    image: image ? absolutePreviewUrl(image.src, siteUrl) : '',
    ...(image?.w && image?.h ? { imageWidth: image.w, imageHeight: image.h } : {}),
    ...(image?.type ? { imageType: image.type } : {}),
    ...(image ? { imageAlt: plainText(image.alt ?? '') || heroAlt || title } : {}),
  };
}

/** Stały podgląd ogólny (strona główna i każdy adres bez własnego pliku). Bez `og:url` — ten plik obsługuje wiele adresów. */
export function genericLinkPreview(siteUrl: string = LINK_PREVIEW_SITE_URL): LinkPreview {
  return {
    slug: null,
    lang: 'pl',
    altLangs: ['en', 'it', 'ko', 'zh'],
    title: 'ICPE Mission — Rejestracja',
    description: 'Rejestracja na wydarzenia ICPE Mission: rekolekcje, konferencje i spotkania. Event registration — ICPE Mission Poland.',
    url: '',
    image: absolutePreviewUrl(LINK_PREVIEW_DEFAULT_IMAGE, siteUrl),
    imageWidth: LINK_PREVIEW_IMAGE_SPEC.w,
    imageHeight: LINK_PREVIEW_IMAGE_SPEC.h,
    imageType: 'image/jpeg',
    imageAlt: 'ICPE Mission — rejestracja na wydarzenia',
  };
}

/** Znaczniki `<head>` podglądu (z `<title>`), każdy w osobnej linii, oznaczone `data-lp-static`. */
export function linkPreviewHead(p: LinkPreview, indent: string = '    '): string {
  const A = `${LINK_PREVIEW_ATTR}="1"`;
  const e = escapeHtml;
  const lines: string[] = [`<title>${e(p.title)}</title>`];
  const meta = (attr: 'name' | 'property', key: string, value: string | number | undefined) => {
    if (value === undefined || value === '') return;
    lines.push(`<meta ${attr}="${key}" content="${e(String(value))}" ${A} />`);
  };
  meta('name', 'description', p.description);
  if (p.noindex) meta('name', 'robots', 'noindex');
  if (p.url) lines.push(`<link rel="canonical" href="${e(p.url)}" ${A} />`);
  meta('property', 'og:type', 'website');
  meta('property', 'og:site_name', LINK_PREVIEW_SITE_NAME);
  meta('property', 'og:url', p.url);
  meta('property', 'og:title', p.title);
  meta('property', 'og:description', p.description);
  meta('property', 'og:locale', OG_LOCALE[p.lang]);
  for (const l of p.altLangs) meta('property', 'og:locale:alternate', OG_LOCALE[l]);
  if (p.image) {
    meta('property', 'og:image', p.image);
    meta('property', 'og:image:secure_url', p.image);
    meta('property', 'og:image:type', p.imageType);
    meta('property', 'og:image:width', p.imageWidth);
    meta('property', 'og:image:height', p.imageHeight);
    meta('property', 'og:image:alt', p.imageAlt);
  }
  meta('name', 'twitter:card', p.image ? 'summary_large_image' : 'summary');
  meta('name', 'twitter:title', p.title);
  meta('name', 'twitter:description', p.description);
  if (p.image) {
    meta('name', 'twitter:image', p.image);
    meta('name', 'twitter:image:alt', p.imageAlt);
  }
  return lines.map((l) => `${indent}${l}`).join('\n');
}

/**
 * Podmienia znaczniki podglądu w zbudowanym `index.html`: usuwa dotychczasowe (oznaczone `data-lp-static`)
 * i `<title>`, wstawia nowe w miejscu tytułu (albo przed `</head>`). Reszta pliku — skrypty, style — bez zmian.
 * Zwraca `null`, gdy dokument nie ma `<head>` (wtedy nie wolno zapisać pliku).
 */
export function applyLinkPreview(html: string, p: LinkPreview): string | null {
  if (typeof html !== 'string' || !/<\/head\s*>/i.test(html)) return null;
  const attr = LINK_PREVIEW_ATTR.replace(/-/g, '\\-');
  const stale = new RegExp(`[ \\t]*<(?:meta|link)\\b[^>]*\\s${attr}(?:=(?:"[^"]*"|'[^']*'|[^\\s>]*))?[^>]*>[ \\t]*\\r?\\n?`, 'gi');
  let out = html.replace(stale, '');
  const block = linkPreviewHead(p);
  const titleRe = /[ \t]*<title\b[^>]*>[\s\S]*?<\/title\s*>/i;
  // Funkcja zamiast tekstu: znaki „$” w tytule nie mogą być potraktowane jako wzorce podstawienia.
  if (titleRe.test(out)) out = out.replace(titleRe, () => block);
  else out = out.replace(/[ \t]*<\/head\s*>/i, (m) => `${block}\n${m}`);
  return out;
}

/** `sitemap.xml`: strona główna + publiczne eventy. */
export function linkPreviewSitemap(slugs: string[], siteUrl: string = LINK_PREVIEW_SITE_URL): string {
  const base = siteUrl.replace(/\/+$/, '');
  const urls = [`${base}/`, ...slugs.filter(isPreviewSlug).map((s) => `${base}/r/${encodeURIComponent(s)}`)];
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url><loc>${escapeHtml(u)}</loc></url>`).join('\n')}\n</urlset>\n`;
}

/** Wymiary i typ obrazu z nagłówka pliku (JPEG, PNG, WebP, GIF); `null` = to nie jest rozpoznany obraz. */
export function imageInfo(bytes: Uint8Array): { w: number; h: number; type: string } | null {
  const b = bytes;
  const n = b.length;
  if (n >= 24 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    const w = ((b[16] << 24) | (b[17] << 16) | (b[18] << 8) | b[19]) >>> 0;
    const h = ((b[20] << 24) | (b[21] << 16) | (b[22] << 8) | b[23]) >>> 0;
    return w > 0 && h > 0 ? { w, h, type: 'image/png' } : null;
  }
  if (n >= 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) {
    const w = b[6] | (b[7] << 8);
    const h = b[8] | (b[9] << 8);
    return w > 0 && h > 0 ? { w, h, type: 'image/gif' } : null;
  }
  if (n >= 30 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) {
    const kind = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (kind === 'VP8 ') return { w: (b[26] | (b[27] << 8)) & 0x3fff, h: (b[28] | (b[29] << 8)) & 0x3fff, type: 'image/webp' };
    if (kind === 'VP8L') {
      const v = (b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)) >>> 0;
      return { w: (v & 0x3fff) + 1, h: ((v >>> 14) & 0x3fff) + 1, type: 'image/webp' };
    }
    if (kind === 'VP8X') return { w: (b[24] | (b[25] << 8) | (b[26] << 16)) + 1, h: (b[27] | (b[28] << 8) | (b[29] << 16)) + 1, type: 'image/webp' };
    return null;
  }
  if (n >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < n) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      if (m === 0xd9 || m === 0xda) break;
      const len = (b[i + 2] << 8) | b[i + 3];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        const h = (b[i + 5] << 8) | b[i + 6];
        const w = (b[i + 7] << 8) | b[i + 8];
        return w > 0 && h > 0 ? { w, h, type: 'image/jpeg' } : null;
      }
      if (len < 2) break;
      i += 2 + len;
    }
  }
  return null;
}

/**
 * Odcisk danych landingu, od których zależy podgląd linku (pola „Podgląd linku” i nagłówek). API porównuje go
 * przed zapisem i po zapisie: zmiana → trzeba przebudować front (nowe pliki `r/<slug>/index.html`).
 */
export function linkPreviewSignature(enabled: boolean, config: LandingConfig | null | undefined): string {
  if (!enabled || !config || !Array.isArray(config.sections)) return 'off';
  const hero = config.sections.find((s) => s && s.type === 'hero' && s.visible !== false) ?? null;
  const about = config.sections.find((s) => s && s.type === 'about' && s.visible !== false) ?? null;
  return JSON.stringify([
    config.seo ?? null,
    hero ? [hero.title ?? null, hero.lead ?? null, hero.dateText ?? null, hero.placeText ?? null, hero.image?.src ?? null, hero.image?.w ?? null, hero.image?.h ?? null, hero.image?.alt ?? null] : null,
    hero?.lead ? null : about?.lead ?? null,
  ]);
}
