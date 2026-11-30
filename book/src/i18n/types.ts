export interface Endorsement {
  name: string;
  role: string;
  text: string;
}

/** Relacja z wydarzenia. `paras` i `closing` mogą zawierać <em>. `photos` = opisy (alt) w kolejności zdjęć z config. */
export interface EventPost {
  tab: string; kind: string; place: string; title: string;
  paras: string[]; closing: string; photos: string[];
}

export interface Dict {
  htmlLang: string;
  nativeName: string;
  title: string;
  subtitle: string;
  /** Separator tytułu i podtytułu w jednej linii (domyślnie '. '). */
  titleSep?: string;
  coauthor: string;
  meta: { title: string; description: string };
  nav: { book: string; editions: string; author: string; endorsements: string; gallery: string; events: string; resources: string; order: string; language: string; menu: string };
  hero: { kicker: string; lede: string; primary: string; primaryHref: 'amazon' | 'polish'; secondary: string; note: string };
  promise: { lead: string; text: string };
  book: { h2: string; p1: string; p2: string; insideH: string; inside: string[]; photoCaption: string; photoAlt: string; coverAlt: string };
  editions: { h2: string; lead: string; available: string; soon: string; order: string; polish: string; notify: string };
  journey: { h2: string; steps: { year: string; place: string; text: string }[] };
  author: { lead: string; p1: string; p2: string; caption: string; alt: string };
  endorsements: { h2: string; count: string; items: Endorsement[] };
  gallery: { h2: string; tabs: { community: string; outreach: string; events: string }; photo: string; close: string; prev: string; next: string };
  resources: {
    h2: string; lead: string;
    items: { extracts: { title: string; text: string }; quotes: { title: string; text: string }; prayers: { title: string; text: string } };
    download: string; soon: string; read: string;
    newsletter: {
      h: string; firstName: string; email: string; submit: string; gdpr: string; fallback: string;
      /** komunikaty formularza i powrotu z linków w mailu (?newsletter=confirmed|unsubscribed|invalid) */
      sending: string; sent: string; error: string; captcha: string; confirmed: string; unsubscribed: string; invalid: string;
    };
  };
  /** Sekcja „Book events”: zakładki z relacjami. Klucze `posts` = `id` z EVENT_POSTS (config.ts). */
  events: { h2: string; lead: string; cta: string; ctaAlt: string; more: string; posts: Record<string, EventPost> };
  footer: { about: string; contact: string; follow: string };
  consent: { text: string; accept: string; decline: string; settings: string };
  extracts: { title: string; lead: string; note: string; copy: string; copied: string; share: string; back: string; ctaH: string; cta: string; description: string };
}
