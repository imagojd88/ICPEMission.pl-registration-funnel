/**
 * „Ekran na żywo” — publiczna strona pokazowa `/live/<slug>?k=<klucz>` (rzutnik podczas prezentacji).
 * Czysta logika wspólna dla API (liczy i OBCINA dane) i frontu (rysuje): poziomy prywatności,
 * skrót imienia, agregaty, lista ostatnich zdarzeń, „ile temu”, faza zapisów.
 *
 * Zasady wiążące:
 *  - na ekran nigdy nie trafia pełne nazwisko, e-mail, telefon, kwoty, diety ani wiek dzieci —
 *    `buildLiveStats` przyjmuje tylko pola z `LiveRegRow` i zwraca tylko to, co wolno na danym poziomie;
 *  - licznik miejsc = OSOBY w zgłoszeniach, które trzymają miejsce (wszystko poza CANCELLED i WAITLIST;
 *    zgłoszenie bez listy uczestników = 1 osoba) — ta sama definicja co `EventsService.takenSpots`
 *    (licznik „X wolnych miejsc z N” w lejku) i `holdsSpot` w dashboardzie;
 *  - żadnych danych zmyślonych: wszystko wynika z wierszy wejściowych.
 *
 * Plik samowystarczalny (moduły shared importują między sobą tylko typy).
 */

/** Poziom prywatności listy: imię + pierwsza litera nazwiska + kraj · tylko kraj · lista wyłączona. */
export type LivePrivacy = 'name' | 'country' | 'off';
export const LIVE_PRIVACY_LEVELS: LivePrivacy[] = ['name', 'country', 'off'];
export const LIVE_PRIVACY_DEFAULT: LivePrivacy = 'name';

/** Nieznana wartość → poziom domyślny. */
export function cleanLivePrivacy(v: unknown): LivePrivacy {
  return v === 'name' || v === 'country' || v === 'off' ? v : LIVE_PRIVACY_DEFAULT;
}

/** Format klucza ekranu: 20–64 znaki z [A-Za-z0-9_-] (losowy, generowany na serwerze). */
export function isLiveKeyFormat(v: unknown): v is string {
  return typeof v === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(v);
}

/** Ile zdarzeń zwraca API. */
export const LIVE_EVENTS_LIMIT = 20;
/** Okno „w ostatnich 10 minutach”. */
export const LIVE_RECENT_WINDOW_MS = 10 * 60 * 1000;

const isLetter = (ch: string) => /\p{L}/u.test(ch);
/** Litera z rozróżnieniem wielkości (łacińska, cyrylica, greka). W pismach bez wielkich liter (koreański, chiński)
 *  jeden znak to często CAŁE nazwisko — dlatego inicjału nazwiska tam nie pokazujemy. */
const isCased = (ch: string) => ch.toLowerCase() !== ch.toUpperCase();

/**
 * „Anna K.” — pierwsze słowo imienia + pierwsza litera nazwiska.
 * Bierzemy TYLKO pierwsze słowo pola „imię” (ktoś mógł wpisać tam imię i nazwisko), najwyżej 20 znaków;
 * słowo z cyfrą albo „@” (e-mail / telefon wpisany w złe pole) jest odrzucane. Brak imienia → null
 * (ekran pokazuje wtedy sam kraj).
 */
export function liveDisplayName(firstName: unknown, lastName: unknown): string | null {
  const first = (typeof firstName === 'string' ? firstName : '').trim().split(/\s+/)[0] ?? '';
  if (!first || /[0-9@]/.test(first) || !isLetter(Array.from(first)[0])) return null;
  const name = Array.from(first).slice(0, 20).join('');
  const shown = name.charAt(0).toUpperCase() + name.slice(1);
  const last = (typeof lastName === 'string' ? lastName : '').trim();
  const firstLetter = Array.from(last).find(isLetter);
  const initial = firstLetter && isCased(firstLetter) ? firstLetter : undefined;
  return initial ? `${shown} ${initial.toUpperCase()}.` : shown;
}

/** Kod kraju ISO 3166-1 alpha-2 wielkimi literami albo null. */
export function liveCountry(v: unknown): string | null {
  const c = typeof v === 'string' ? v.trim().toUpperCase() : '';
  return /^[A-Z]{2}$/.test(c) ? c : null;
}

/** Zgłoszenie trzyma miejsce: wszystko poza anulowanym i listą rezerwową (jak `holdsSpot` / `takenSpots`). */
export function liveHoldsSpot(status: string | null | undefined): boolean {
  return status !== 'CANCELLED' && status !== 'WAITLIST';
}

/** Wiersz wejściowy — tylko to, czego ekran potrzebuje (serwer NIE przekazuje tu e-maila, telefonu, kwot). */
export interface LiveRegRow {
  /** identyfikator do kluczy animacji — serwer podaje skrót (nie prawdziwe id zgłoszenia) */
  id: string;
  status: string;
  createdAt: string | Date;
  /** liczba uczestników zgłoszenia (0 → liczone jako 1) */
  people: number;
  firstName?: unknown;
  lastName?: unknown;
  countryCode?: unknown;
  /** chwila zaksięgowania PIERWSZEJ wpłaty (status PAID) albo null */
  paidAt?: string | Date | null;
}

export interface LiveEvent {
  id: string;
  /** `registration` = nowe zgłoszenie, `payment` = zaksięgowana wpłata (bez kwoty) */
  type: 'registration' | 'payment';
  at: string;
  people: number;
  /** null na poziomie `country` albo gdy brak imienia */
  name: string | null;
  countryCode: string | null;
  /** czy zgłoszenie ma dziś zaksięgowaną wpłatę (znaczek „opłacone”) */
  paid: boolean;
}

export interface LiveStats {
  /** zajęte miejsca (osoby) */
  taken: number;
  /** limit miejsc eventu albo null (bez limitu) */
  capacity: number | null;
  /** zostało miejsc (0 przy przekroczeniu) albo null */
  left: number | null;
  /** limit osiągnięty lub przekroczony */
  full: boolean;
  /** twardy limit miejsc: po komplecie zapisy zamieniają się w listę oczekujących (limit miękki / brak limitu → false) */
  hard: boolean;
  /** miejsca zarezerwowane dla zaproszonych z listy oczekujących (liczą się do twardego limitu; inaczej 0) */
  reserved: number;
  /** liczba wpisów na liście oczekujących — SAMA LICZBA, bez żadnych danych osób; null = limit nie jest twardy */
  waitlist: number | null;
  /** liczba zgłoszeń trzymających miejsce */
  registrations: number;
  /** zgłoszenia z zaksięgowaną wpłatą */
  paidRegistrations: number;
  /** liczba różnych krajów zamieszkania */
  countries: number;
  /** nowe zgłoszenia w ostatnich 10 minutach */
  recentRegistrations: number;
  /** ostatnie zdarzenia, najnowsze pierwsze; puste przy `off` */
  events: LiveEvent[];
}

const ms = (d: string | Date | null | undefined): number => {
  if (!d) return NaN;
  return d instanceof Date ? d.getTime() : new Date(d).getTime();
};

/**
 * Agregaty + lista ostatnich zdarzeń, już OBCIĘTE do poziomu prywatności.
 * Anulowane i lista rezerwowa nie liczą się nigdzie i nie pojawiają się na liście.
 */
export function buildLiveStats(
  rows: LiveRegRow[],
  opts: {
    now: number; capacity?: number | null; privacy: LivePrivacy; limit?: number;
    /** twardy limit miejsc + rezerwacje zaproszeń + liczba oczekujących (same liczby). Bez tych pól wynik jak przed 18.12.2026. */
    hardCapacity?: boolean | null; reserved?: number | null; waitlistCount?: number | null;
  },
): LiveStats {
  const privacy = cleanLivePrivacy(opts.privacy);
  const limit = Math.max(0, Math.trunc(opts.limit ?? LIVE_EVENTS_LIMIT));
  const cap = opts.capacity && opts.capacity > 0 ? Math.trunc(opts.capacity) : null;
  let taken = 0;
  let registrations = 0;
  let paidRegistrations = 0;
  let recentRegistrations = 0;
  const countries = new Set<string>();
  const events: LiveEvent[] = [];
  for (const r of rows) {
    if (!liveHoldsSpot(r.status)) continue;
    const people = Math.max(1, Math.trunc(Number(r.people) || 0));
    const created = ms(r.createdAt);
    const paidAt = ms(r.paidAt);
    const paid = Number.isFinite(paidAt);
    const country = liveCountry(r.countryCode);
    taken += people;
    registrations += 1;
    if (paid) paidRegistrations += 1;
    if (country) countries.add(country);
    if (Number.isFinite(created) && created <= opts.now && opts.now - created <= LIVE_RECENT_WINDOW_MS) recentRegistrations += 1;
    if (privacy === 'off') continue;
    const name = privacy === 'name' ? liveDisplayName(r.firstName, r.lastName) : null;
    if (Number.isFinite(created)) {
      events.push({ id: `r-${r.id}`, type: 'registration', at: new Date(created).toISOString(), people, name, countryCode: country, paid });
    }
    if (paid) {
      events.push({ id: `p-${r.id}`, type: 'payment', at: new Date(paidAt).toISOString(), people, name, countryCode: country, paid: true });
    }
  }
  events.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? -1 : 1));
  const hard = cap !== null && opts.hardCapacity === true;
  const reserved = hard ? Math.max(0, Math.trunc(Number(opts.reserved) || 0)) : 0;
  return {
    taken,
    capacity: cap,
    left: cap === null ? null : Math.max(0, cap - taken - reserved),
    full: cap !== null && taken + reserved >= cap,
    hard,
    reserved,
    waitlist: hard ? Math.max(0, Math.trunc(Number(opts.waitlistCount) || 0)) : null,
    registrations,
    paidRegistrations,
    countries: countries.size,
    recentRegistrations,
    events: events.slice(0, limit),
  };
}


/**
 * Zgodnie z `RegistrationsService.create`: zgłoszenie jest przyjmowane, gdy event ma status OPEN
 * i minął `registrationOpensAt`. Limit MIĘKKI zapisów nie blokuje; przy twardym (`LiveStats.hard`) faza zostaje
 * `open`, a po komplecie ekran pokazuje „Full — waiting list open” (`liveCapacityNote`).
 */
export function livePhase(input: { status: string; opensAt: string | Date | null | undefined; now: number }): LivePhase {
  if (input.status !== 'OPEN') return 'closed';
  const o = ms(input.opensAt);
  return Number.isFinite(o) && o > input.now ? 'before' : 'open';
}

export type LiveLang = 'pl' | 'en';

/**
 * Jedno miejsce, które wybiera napis stanu limitu na ekranie:
 *  - `none`           — są wolne miejsca albo brak limitu,
 *  - `soft_open`      — limit miękki osiągnięty, zapisy działają dalej („Limit reached · Sign-ups are still open”),
 *  - `hard_waitlist`  — twardy limit, komplet, zapisy otwarte → „Full — waiting list open”,
 *  - `full_closed`    — komplet i zapisy zamknięte.
 */
export type LiveCapacityNote = 'none' | 'soft_open' | 'hard_waitlist' | 'full_closed';
export function liveCapacityNote(stats: Pick<LiveStats, 'full' | 'hard'>, phase: LivePhase): LiveCapacityNote {
  if (!stats.full) return 'none';
  if (phase === 'closed') return 'full_closed';
  return stats.hard ? 'hard_waitlist' : 'soft_open';
}

/** „przed chwilą” / „3 min temu” / „2 godz. temu” — krótko, do rzutnika. Ujemna różnica = „przed chwilą”. */
export function liveAgo(diffMs: number, lang: LiveLang = 'en'): string {
  const s = Math.max(0, Math.floor(diffMs / 1000));
  const pl = lang === 'pl';
  if (s < 60) return pl ? 'przed chwilą' : 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return pl ? `${m} min temu` : `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return pl ? `${h} godz. temu` : `${h} h ago`;
  const d = Math.floor(h / 24);
  return pl ? `${d} ${d === 1 ? 'dzień' : 'dni'} temu` : `${d} d ago`;
}

/** Polska odmiana: 1 osoba, 2–4 osoby, 5+ osób (12–14 osób). */
export function livePeopleLabel(n: number, lang: LiveLang = 'en'): string {
  if (lang !== 'pl') return n === 1 ? '1 person' : `${n} people`;
  const d = n % 10;
  const h = n % 100;
  if (n === 1) return '1 osoba';
  return `${n} ${d >= 2 && d <= 4 && !(h >= 12 && h <= 14) ? 'osoby' : 'osób'}`;
}

/** Flaga kraju (emoji z kodu ISO) albo ''. */
export function liveFlag(code: string | null | undefined): string {
  const c = liveCountry(code);
  if (!c) return '';
  return String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65, 0x1f1e6 + c.charCodeAt(1) - 65);
}

/** Stan typu pokoju z limitem na ekranie. */
export interface LiveRoom {
  id: string;
  name: string | Record<string, string>;
  /** wolne dla zapisu publicznego (po odjęciu rezerwy dla gości specjalnych) */
  left: number;
  /** pula dla zapisu publicznego = limit − rezerwa */
  total: number;
  soldOut: boolean;
}

/**
 * Typy pokoi Z LIMITEM: „zostały 2 z 4”. `available` = wynik `roomAvailability` (istniejąca logika stanów pokoi);
 * `total` to pula publiczna (stock − rezerwa), żeby „z N” zgadzało się z tym, co gość może faktycznie zarezerwować.
 */
export function liveRooms(
  rooms: Array<{ id: string; name: string | Record<string, string>; stock?: number; reserved?: number }> | null | undefined,
  available: Record<string, number>,
): LiveRoom[] {
  const out: LiveRoom[] = [];
  for (const r of rooms ?? []) {
    const stock = Number(r.stock ?? 0);
    if (!(stock > 0) || !(r.id in available)) continue;
    const reserve = Math.min(stock, Math.max(0, Number(r.reserved ?? 0)));
    const total = Math.max(0, stock - reserve);
    const left = Math.max(0, Math.min(total, Number(available[r.id]) || 0));
    out.push({ id: r.id, name: r.name, left, total, soldOut: left <= 0 });
  }
  return out;
}

/** Faza zapisów: przed startem · zapisy działają · zamknięte (status eventu inny niż OPEN). */
export type LivePhase = 'before' | 'open' | 'closed';

/** Odpowiedź `GET /live/:slug?k=…` — wszystko, co ekran dostaje (już obcięte do poziomu prywatności). */
export interface LivePayload {
  slug: string;
  title: { pl?: string; en?: string; it?: string };
  startsAt: string;
  endsAt: string;
  location: string;
  /** before = odliczanie do startu zapisów; open = zapisy działają; closed = event nie przyjmuje zgłoszeń */
  phase: LivePhase;
  opensAt: string | null;
  /** adres zapisu (lejek `/r/<slug>`) — do kodu QR */
  registerUrl: string;
  privacy: LivePrivacy;
  stats: LiveStats;
  rooms: LiveRoom[];
  /** co ile front ma pytać (ms) */
  pollMs: number;
  /** czas serwera (ISO) — „ile temu” liczone względem niego, nie zegara rzutnika */
  serverTime: string;
}
