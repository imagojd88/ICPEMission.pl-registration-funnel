// Dane wspólne dla wszystkich języków: linki, wydania, galeria, premiera.
// Teksty są w src/i18n/<lang>.ts.

export const LANGS = ['en', 'pl', 'it', 'es'] as const;
export type Lang = (typeof LANGS)[number];
export const DEFAULT_LANG: Lang = 'en';

export const LINKS = {
  amazon: 'https://www.amazon.com/Cast-Light-Story-ICPE-Mission/dp/1505135958/',
  polishEdition: 'https://icpemission.pl/promyk-swiatla',
  icpe: 'https://icpe.org/',
  instagram: 'https://www.instagram.com/icpemission360/',
  facebook: 'https://www.facebook.com/profile.php?id=100068380218392',
  email: 'book@icpe.org',
  phone: '+39 06 6651 2891',
  mobile: '+39 351 893 2270',
  address: 'Via Licio Giorgieri 64, 00165 Roma, Italia',
};

/**
 * Lista mailowa („Join the email community”): zapis przez API ICPE (`api/src/book-newsletter`),
 * double opt-in (mail z linkiem potwierdzającym). Puste → przycisk „napisz do nas” (mailto).
 */
export const NEWSLETTER_API = 'https://icpe-api.onrender.com/book-newsletter/subscribe';

/**
 * Cloudflare Turnstile (captcha) — klucz publiczny „Site key” widgetu (Cloudflare ▸ Turnstile).
 * Klucz tajny („Secret key”) wpisuje się w Renderze jako TURNSTILE_SECRET usługi icpe-api.
 * Puste → formularz bez captcha (działa, ale bez ochrony przed botami poza pułapką i limitem).
 */
export const TURNSTILE_SITE_KEY = '0x4AAAAAAGaCUJ0WOtgVFu05';

/**
 * Google Analytics 4 — identyfikator strumienia danych (Admin ▸ Strumienie danych ▸ G-XXXXXXXXXX).
 * Puste → GA i baner zgody się nie pokazują. GA ładuje się dopiero po kliknięciu „Akceptuję”.
 */
export const GA_ID = 'G-GXFTQF41HN';

/** Darmowe materiały. `file` = PDF w public/files/, `page` = podstrona (np. 'extracts'). Oba puste → „wkrótce”. */
export const RESOURCES: { key: 'extracts' | 'quotes' | 'prayers'; file: string; page?: string }[] = [
  { key: 'extracts', file: '', page: 'extracts' },
  { key: 'quotes', file: '/files/a-cast-of-light-quotes.pdf' },
  { key: 'prayers', file: '' },
];

/** Wydania. `status`: available | soon. Język strony nie musi mieć wydania. */
export const EDITIONS: { lang: Lang; native: string; title: string; status: 'available' | 'soon'; href?: string; format?: string }[] = [
  { lang: 'en', native: 'English', title: 'A Cast of Light: The Story of the ICPE Mission', status: 'available', href: LINKS.amazon },
  { lang: 'pl', native: 'Polski', title: 'Promyk Światła. Historia ICPE Mission', status: 'available', href: LINKS.polishEdition },
  { lang: 'it', native: 'Italiano', title: 'Un raggio di luce La storia dell’ICPE Mission', status: 'soon' },
  { lang: 'es', native: 'Español', title: 'Un destello de luz. La historia de la misión ICPE', status: 'soon', format: 'eBook' },
];

type EventPhoto = { file: string; w: number; h: number };
const ph = (file: string, w: number, h: number): EventPhoto => ({ file, w, h });

/**
 * Sekcja „Book events”: zakładki z relacjami, od najnowszej (pierwsza jest otwarta).
 * Teksty w i18n → events.posts[id]. Zdjęcia w public/img/events/ (pełne + thumb-…).
 * `rows` = rzędy zdjęć (w rzędzie wspólna wysokość, bez kadrowania); opisy `photos` idą w tej samej kolejności.
 * `pull` = numer akapitu wyróżnionego jako cytat (opcjonalnie).
 */
export const EVENT_POSTS: { id: string; date: string; pull?: number; rows: EventPhoto[][] }[] = [
  {
    id: 'krakow-2026', date: '2026-10-16', pull: 3,
    rows: [
      [ph('krakow-01.jpg', 1600, 1121)],
      [ph('krakow-02.jpg', 901, 1600), ph('krakow-03.jpg', 1186, 1126)],
      [ph('krakow-04.jpg', 1152, 1127), ph('krakow-05.jpg', 1105, 1600)],
      [ph('krakow-06.jpg', 1600, 900)],
    ],
  },
  {
    id: 'malta-2025', date: '2025-10-24',
    rows: [
      [ph('malta-08.jpg', 1600, 1066)],
      [ph('malta-01.jpg', 900, 1600), ph('malta-10.jpg', 1066, 1600), ph('malta-03.jpg', 900, 1600)],
      [ph('malta-07.jpg', 1600, 900)],
      [ph('malta-04.jpg', 900, 1600), ph('malta-05.jpg', 900, 1600), ph('malta-02.jpg', 900, 1600)],
      [ph('malta-06.jpg', 900, 1600), ph('malta-09.jpg', 1472, 1600)],
    ],
  },
];

/** Galeria: pliki w public/img/gallery/ (pełne + thumb-…). Wymiary pełnych plików. */
export const GALLERY: Record<'community' | 'outreach' | 'events', { file: string; w: number; h: number }[]> = {
  community: [
    ['community-01.jpg', 1400, 788], ['community-02.jpg', 1400, 938], ['community-03.jpg', 1400, 792],
    ['community-04.jpg', 1116, 768], ['community-05.jpg', 1400, 962], ['community-06.jpg', 1400, 940],
    ['community-07.jpg', 1400, 931],
  ].map(([file, w, h]) => ({ file: file as string, w: w as number, h: h as number })),
  outreach: [
    ['outreach-01.jpg', 1024, 768], ['outreach-02.jpg', 1400, 1050], ['outreach-03.jpg', 882, 550],
    ['outreach-04.jpg', 882, 593], ['outreach-05.jpg', 1113, 768], ['outreach-06.jpg', 750, 500],
    ['outreach-07.jpg', 912, 1400], ['outreach-08.jpg', 1400, 991], ['outreach-09.jpg', 1400, 933],
    ['outreach-10.jpg', 1400, 786], ['outreach-11.jpg', 1400, 935], ['outreach-12.jpg', 1050, 1400],
    ['outreach-13.jpg', 1400, 935], ['outreach-14.jpg', 1400, 924], ['outreach-15.jpg', 1400, 958],
    ['outreach-16.jpg', 1400, 980], ['outreach-17.jpg', 1400, 942], ['outreach-18.jpg', 1400, 1024],
    ['outreach-19.jpg', 1400, 897], ['outreach-20.jpg', 1400, 787], ['outreach-21.jpg', 1400, 1050],
    ['outreach-22.jpg', 1198, 768], ['outreach-23.jpg', 1185, 756], ['outreach-24.jpg', 876, 593],
  ].map(([file, w, h]) => ({ file: file as string, w: w as number, h: h as number })),
  events: [
    ['events-01.jpg', 1400, 1050], ['events-02.jpg', 1400, 905], ['events-03.jpg', 1400, 966],
    ['events-04.jpg', 1133, 768], ['events-05.jpg', 1090, 1400], ['events-06.jpg', 1130, 768],
    ['events-07.jpg', 951, 1400],
  ].map(([file, w, h]) => ({ file: file as string, w: w as number, h: h as number })),
};

/** Okładka per język (public/img). Brak wpisu → okładka angielska. */
export const COVERS: Partial<Record<Lang, { src: string; w: number; h: number }>> = {
  es: { src: '/img/cover-es.jpg', w: 624, h: 946 },
};
export const DEFAULT_COVER = { src: '/img/cover.jpg', w: 986, h: 1500 };

export function langPath(lang: Lang): string {
  return lang === DEFAULT_LANG ? '/' : `/${lang}/`;
}
