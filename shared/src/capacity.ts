/**
 * „Twardy limit miejsc” i „Lista oczekujących (komplet miejsc)” — czysta logika wspólna dla API i frontu.
 *
 * NIE mylić z:
 *  - listą zainteresowanych przed otwarciem zapisów (`WaitlistEntry`, mail `WAITLIST_OPEN`, strona z licznikiem),
 *  - statusem zgłoszenia `WAITLIST` („lista rezerwowa” — pełne zgłoszenie odłożone ręcznie przez admina).
 *
 * Zasady wiążące (decyzje właściciela, 12.12.2026):
 *  - liczą się OSOBY (dorośli i dzieci, także bezpłatne) w zgłoszeniach, które trzymają miejsce: wszystko poza
 *    `CANCELLED` i `WAITLIST` — ta sama definicja co `EventsService.takenSpots`, `liveHoldsSpot`, `holdsSpot`;
 *    zgłoszenie nieopłacone trzyma miejsce od chwili zapisu;
 *  - do limitu liczą się też REZERWACJE dla osób zaproszonych z listy oczekujących (wpis `INVITED` z nieprzeterminowanym
 *    terminem) — tyle miejsc, ile osób ma wpis;
 *  - żadnego częściowego przyjęcia: zgłoszenie mieści się w całości albo wcale;
 *  - zwolnione miejsce nie przechodzi samo na kolejną osobę — zaprasza admin (rezerwacja imienna) ALBO, od 18.12.2026,
 *    działa „okno pierwszeństwa listy” (sekcja niżej): mail do wszystkich czekających naraz, a miejsce staje się
 *    publiczne dopiero po N godzinach;
 *  - limit miękki (pole wyboru wyłączone) = wszystko jak dotąd: `capacity` jest tylko licznikiem.
 *
 * Plik samowystarczalny (moduły shared importują między sobą tylko typy).
 */

export type SpotLang = 'pl' | 'en' | 'it' | 'ko' | 'zh';

/** Domyślny czas ważności zaproszenia z listy oczekujących (godziny) i dozwolony zakres. */
export const SPOT_INVITE_HOURS_DEFAULT = 72;
export const SPOT_INVITE_HOURS_MIN = 1;
export const SPOT_INVITE_HOURS_MAX = 24 * 30;

/** Kod błędu 409, gdy zgłoszenie nie mieści się w limicie miejsc. */
export const EVENT_FULL_CODE = 'EVENT_FULL';
/** Kod błędu 409, gdy ktoś zapisuje się na listę oczekujących, a jego grupa mieści się w wolnych miejscach. */
export const SPOTS_AVAILABLE_CODE = 'SPOTS_AVAILABLE';

/** Najwięcej osób w jednym wpisie na liście oczekujących. */
export const SPOT_ENTRY_MAX_PEOPLE = 30;

/** Godziny ważności zaproszenia: liczba całkowita 1–720; wszystko inne → 72. */
export function cleanInviteHours(v: unknown): number {
  const n = Math.trunc(Number(v));
  if (!Number.isFinite(n) || n < SPOT_INVITE_HOURS_MIN) return SPOT_INVITE_HOURS_DEFAULT;
  return Math.min(SPOT_INVITE_HOURS_MAX, n);
}

/** Zgłoszenie trzyma miejsce: wszystko poza anulowanym i listą rezerwową. */
export function spotHolding(status: string | null | undefined): boolean {
  return status !== 'CANCELLED' && status !== 'WAITLIST';
}

/** Liczba osób zgłoszenia do limitu: liczba uczestników, najmniej 1 (zgłoszenie bez listy osób = 1 osoba). */
export function spotPeople(participants: unknown): number {
  const n = Math.trunc(Number(participants) || 0);
  return Math.max(1, n);
}

// ── Stan limitu ─────────────────────────────────────────────────────────────────────────────

export interface CapacityState {
  /** event ma limit miejsc (`capacity` > 0) */
  limited: boolean;
  /** limit jest twardy (blokuje zapisy); przy `limited: false` zawsze false */
  hard: boolean;
  capacity: number | null;
  /** osoby w zgłoszeniach trzymających miejsce */
  taken: number;
  /** miejsca zarezerwowane dla zaproszonych z listy oczekujących (ważne zaproszenia); przy limicie miękkim 0 */
  reserved: number;
  /** wolne miejsca dla zapisu publicznego (nigdy poniżej 0); null = bez limitu */
  free: number | null;
  /** o ile zajęte + zarezerwowane przekraczają limit (0 = mieści się) */
  over: number;
  /** limit osiągnięty lub przekroczony (z rezerwacjami) */
  full: boolean;
}

/**
 * Stan limitu eventu. Rezerwacje zaproszeń liczą się TYLKO przy twardym limicie
 * (przy miękkim listy oczekujących nie ma, więc wynik jest identyczny jak przed zmianą).
 */
export function capacityState(input: {
  capacity?: number | null;
  hardCapacity?: boolean | null;
  taken?: number | null;
  reserved?: number | null;
}): CapacityState {
  const cap = Number(input.capacity) > 0 ? Math.trunc(Number(input.capacity)) : null;
  const hard = cap !== null && input.hardCapacity === true;
  const taken = Math.max(0, Math.trunc(Number(input.taken) || 0));
  const reserved = hard ? Math.max(0, Math.trunc(Number(input.reserved) || 0)) : 0;
  if (cap === null) return { limited: false, hard: false, capacity: null, taken, reserved: 0, free: null, over: 0, full: false };
  const used = taken + reserved;
  return { limited: true, hard, capacity: cap, taken, reserved, free: Math.max(0, cap - used), over: Math.max(0, used - cap), full: used >= cap };
}

export type CapacityDecision =
  /** mieści się (albo limit nie jest twardy) */
  | { ok: true }
  /** nie ma ani jednego wolnego miejsca */
  | { ok: false; reason: 'full'; available: 0; requested: number }
  /** są wolne miejsca, ale mniej niż osób w zgłoszeniu — bez częściowego przyjęcia */
  | { ok: false; reason: 'too_many'; available: number; requested: number };

/**
 * Czy zgłoszenie na `requested` osób mieści się w twardym limicie.
 *
 * `ownReserved` — miejsca zarezerwowane dla TEJ osoby (ważne zaproszenie z listy oczekujących). Wtedy `state` musi
 * być policzony BEZ jej własnej rezerwacji (`reserved` = rezerwacje pozostałych zaproszonych), czyli `state.free`
 * już zawiera jej miejsca. Gość mieści się do liczby wolnych miejsc, a zawsze co najmniej do własnej rezerwacji
 * (także gdy admin w międzyczasie przekroczył limit) — rezerwacja nie jest liczona podwójnie.
 */
export function capacityDecision(state: CapacityState, requested: number, ownReserved = 0): CapacityDecision {
  if (!state.hard || state.free === null) return { ok: true };
  const n = Math.max(1, Math.trunc(Number(requested) || 0));
  const own = Math.max(0, Math.trunc(Number(ownReserved) || 0));
  const available = Math.max(state.free, own);
  if (n <= available) return { ok: true };
  return available <= 0 ? { ok: false, reason: 'full', available: 0, requested: n } : { ok: false, reason: 'too_many', available, requested: n };
}

/**
 * O ile limit BĘDZIE przekroczony po dodaniu `adding` osób (panel: „to przekroczy limit o N”) — łącznie,
 * razem z ewentualnym wcześniejszym przekroczeniem. 0 = mieści się, nic nie dochodzi albo limit nie jest twardy.
 */
export function overLimitBy(state: CapacityState, adding: number): number {
  if (!state.hard || state.capacity === null) return 0;
  const n = Math.max(0, Math.trunc(Number(adding) || 0));
  if (n === 0) return 0;
  return Math.max(0, state.taken + state.reserved + n - state.capacity);
}

/** „zajęte 197 / 200 + 5 zarezerwowanych dla zaproszonych” — znacznik stanu limitu w panelu (po polsku). */
export function capacityLabel(state: CapacityState): string {
  if (!state.limited || state.capacity === null) return `zajęte ${state.taken} (bez limitu miejsc)`;
  const res = state.reserved > 0 ? ` + ${state.reserved} ${state.reserved === 1 ? 'zarezerwowane' : 'zarezerwowanych'} dla zaproszonych` : '';
  const tail = state.over > 0 ? ` · limit przekroczony o ${state.over}` : state.hard ? ` · wolne ${state.free}` : '';
  return `zajęte ${state.taken} / ${state.capacity}${res}${tail}`;
}

/** Stan limitu z publicznych pól eventu (`GET /r/:slug`): `capacity`, `hardCapacity`, `registeredCount`, `spotsReserved`. */
export function eventCapacityState(event: {
  capacity?: number | null; hardCapacity?: boolean | null; registeredCount?: number | null; spotsReserved?: number | null;
} | null | undefined): CapacityState {
  return capacityState({ capacity: event?.capacity, hardCapacity: event?.hardCapacity, taken: event?.registeredCount, reserved: event?.spotsReserved });
}

// ── Lista oczekujących (komplet miejsc) ─────────────────────────────────────────────────────

/** Status zapisany w bazie. */
export type SpotEntryStatus = 'WAITING' | 'INVITED' | 'REGISTERED' | 'LEFT' | 'REMOVED';
/**
 * Stan wyliczany: `expired` = zaproszenie wygasło (wpis wrócił na listę ze znacznikiem) — NIE jest zapisywany w bazie,
 * wynika z terminu, więc nie potrzeba żadnego automatu ani crona.
 */
export type SpotEntryState = 'waiting' | 'invited' | 'expired' | 'registered' | 'left' | 'removed';

export interface SpotEntryLike {
  status?: string | null;
  inviteExpiresAt?: string | Date | null;
  adults?: number | null;
  children?: number | null;
}

const timeOf = (d: string | Date | null | undefined): number => {
  if (!d) return NaN;
  return d instanceof Date ? d.getTime() : new Date(d).getTime();
};

export function spotEntryState(entry: SpotEntryLike, now: number): SpotEntryState {
  switch (entry.status) {
    case 'REGISTERED': return 'registered';
    case 'LEFT': return 'left';
    case 'REMOVED': return 'removed';
    case 'INVITED': {
      const exp = timeOf(entry.inviteExpiresAt);
      return Number.isFinite(exp) && exp > now ? 'invited' : 'expired';
    }
    default: return 'waiting';
  }
}

/** Wpis czeka na liście (także po wygaśnięciu zaproszenia). */
export function spotEntryOnList(entry: SpotEntryLike, now: number): boolean {
  const s = spotEntryState(entry, now);
  return s === 'waiting' || s === 'expired';
}

/** Wpis jest widoczny na liście w panelu (czeka albo ma ważne zaproszenie). */
export function spotEntryActive(entry: SpotEntryLike, now: number): boolean {
  const s = spotEntryState(entry, now);
  return s === 'waiting' || s === 'expired' || s === 'invited';
}

/** Liczba osób wpisu (dorośli + dzieci), najmniej 1. */
export function spotEntryPeople(entry: { adults?: number | null; children?: number | null }): number {
  const a = Math.max(0, Math.trunc(Number(entry.adults) || 0));
  const c = Math.max(0, Math.trunc(Number(entry.children) || 0));
  return Math.max(1, a + c);
}

/** Miejsca zarezerwowane dla zaproszonych: suma osób wpisów z WAŻNYM zaproszeniem. */
export function reservedSpots(entries: SpotEntryLike[], now: number): number {
  let sum = 0;
  for (const e of entries) if (spotEntryState(e, now) === 'invited') sum += spotEntryPeople(e);
  return sum;
}

/** Liczba wpisów czekających na liście (także z wygasłym zaproszeniem) — tylko liczba, np. na ekran na żywo. */
export function waitingCount(entries: SpotEntryLike[], now: number): number {
  return entries.filter((e) => spotEntryOnList(e, now)).length;
}

/** Termin ważności zaproszenia wysłanego teraz. */
export function inviteExpiry(now: number, hours: unknown): Date {
  return new Date(now + cleanInviteHours(hours) * 3_600_000);
}

export interface SpotJoinInput {
  firstName: string;
  lastName: string;
  email: string;
  countryCode: string | null;
  adults: number;
  children: number;
  phone: string | null;
  note: string | null;
  locale: SpotLang;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

/**
 * Porządkuje i sprawdza dane zapisu na listę. Zwraca dane albo kod pierwszego błędu
 * (`name` | `email` | `country` | `people` | `consent`) — front tłumaczy kod na komunikat.
 */
export function cleanSpotJoin(raw: unknown, opts: { requireConsent?: boolean } = {}): { ok: true; data: SpotJoinInput } | { ok: false; error: 'name' | 'email' | 'country' | 'people' | 'consent' } {
  const r = (raw ?? {}) as Record<string, unknown>;
  const firstName = str(r.firstName, 80);
  const lastName = str(r.lastName, 80);
  if (!firstName || !lastName) return { ok: false, error: 'name' };
  const email = str(r.email, 200).toLowerCase();
  if (!EMAIL_RE.test(email)) return { ok: false, error: 'email' };
  const cc = str(r.countryCode, 10).toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) return { ok: false, error: 'country' };
  const adults = Math.trunc(Number(r.adults));
  const children = Math.trunc(Number(r.children ?? 0));
  if (!Number.isFinite(adults) || !Number.isFinite(children) || adults < 1 || children < 0 || adults + children > SPOT_ENTRY_MAX_PEOPLE) {
    return { ok: false, error: 'people' };
  }
  if (opts.requireConsent !== false && r.consent !== true) return { ok: false, error: 'consent' };
  const locale = (['pl', 'en', 'it', 'ko', 'zh'] as const).find((l) => l === r.locale) ?? 'pl';
  const note = typeof r.note === 'string' ? r.note.trim().slice(0, 1000) : '';
  return { ok: true, data: { firstName, lastName, email, countryCode: cc, adults, children, phone: str(r.phone, 40) || null, note: note || null, locale } };
}

// ── Okno pierwszeństwa listy oczekujących (od 18.12.2026) ──────────────────────────────────

/**
 * Decyzja właściciela (18.12.2026): gdy przy twardym limicie zwolni się miejsce, a na liście ktoś czeka,
 * mail dostają WSZYSCY czekający naraz (kto pierwszy się zapisze, ten ma miejsce — to NIE jest rezerwacja),
 * a zwolnione miejsca są dla zapisu publicznego niedostępne przez N godzin (domyślnie 12).
 *
 * Okno to dwa znaczniki czasu na instancji eventu (`waitlistPriorityStartedAt`, `waitlistPriorityUntil`) —
 * koniec okna wynika z samego czasu (bez crona). Okno jest CZYNNE tylko wtedy, gdy jednocześnie: limit jest twardy,
 * termin jeszcze nie minął, są wolne miejsca i ktoś czeka na liście. Gdy zabraknie wolnych miejsc albo czekających,
 * okno przestaje działać samo (nic nie trzeba zapisywać).
 *
 * Rezerwacje imienne (ręczne zaproszenia admina) NIE wchodzą do puli okna: `state.free` jest już po ich odjęciu.
 */
export const SPOT_PRIORITY_HOURS_DEFAULT = 12;
export const SPOT_PRIORITY_HOURS_MIN = 1;
export const SPOT_PRIORITY_HOURS_MAX = 168;

/** Godziny pierwszeństwa listy: liczba całkowita 1–168; wszystko inne → 12. */
export function cleanPriorityHours(v: unknown): number {
  const n = Math.trunc(Number(v));
  if (!Number.isFinite(n) || n < SPOT_PRIORITY_HOURS_MIN) return SPOT_PRIORITY_HOURS_DEFAULT;
  return Math.min(SPOT_PRIORITY_HOURS_MAX, n);
}

/** Opcja „Zwolnione miejsca najpierw dla listy oczekujących”: domyślnie WŁĄCZONA (wyłącza ją tylko jawne `false`). */
export function priorityEnabled(v: unknown): boolean {
  return v !== false;
}

export interface PriorityWindow {
  /** okno czynne: publiczny zapis nie widzi wolnych miejsc */
  active: boolean;
  /** początek i koniec okna (ISO) — tylko gdy czynne */
  startedAt: string | null;
  until: string | null;
  /** wolne miejsca dla osób z listy (wchodzących osobistym linkiem) — przy czynnym oknie cała pula */
  listFree: number;
  /** wolne miejsca dla zapisu publicznego: 0 przy czynnym oknie, inaczej `state.free` (null = bez limitu) */
  publicFree: number | null;
}

/**
 * Stan okna pierwszeństwa. `waiting` — liczba wpisów czekających na liście (także z wygasłym zaproszeniem).
 * Limit miękki / brak limitu / brak znacznika → okno nieczynne, `publicFree` = `state.free` (jak przed zmianą).
 */
export function priorityWindow(input: {
  state: CapacityState;
  waiting: number;
  startedAt?: string | Date | null;
  until?: string | Date | null;
  now: number;
}): PriorityWindow {
  const { state } = input;
  const until = timeOf(input.until);
  const free = state.free ?? 0;
  const active = state.hard && Number.isFinite(until) && until > input.now && free > 0 && Math.trunc(Number(input.waiting) || 0) > 0;
  if (!active) return { active: false, startedAt: null, until: null, listFree: state.hard ? free : 0, publicFree: state.free };
  const started = timeOf(input.startedAt);
  return {
    active: true,
    startedAt: Number.isFinite(started) ? new Date(started).toISOString() : null,
    until: new Date(until).toISOString(),
    listFree: free,
    publicFree: 0,
  };
}

/**
 * Stan limitu widziany przez zapis PUBLICZNY: przy czynnym oknie wolne miejsca są doliczone do „zarezerwowanych”
 * (wolne 0, komplet) — strona eventu, lejek i ekran na żywo zachowują się jak przy komplecie z otwartą listą.
 * Okno nieczynne → ten sam obiekt.
 */
export function publicCapacityState(state: CapacityState, win: PriorityWindow): CapacityState {
  if (!win.active || state.free === null) return state;
  return { ...state, reserved: state.reserved + state.free, free: 0, full: true };
}

export type PriorityRelease =
  /** nic nie robić (opcja wyłączona, nic się nie zwolniło, brak wolnych miejsc albo nikt nie czeka) */
  | { kind: 'none' }
  /** nowe okno: mail do WSZYSTKICH czekających */
  | { kind: 'open'; startedAt: Date; until: Date }
  /** okno już trwa: zwolnione miejsca dołączają do puli, termin BEZ zmian; mail tylko do tych, którzy w tym oknie go nie dostali */
  | { kind: 'keep'; startedAt: Date; until: Date };

/**
 * Co zrobić po operacji, która mogła zwolnić miejsca (wołane pod blokadą eventu, ze stanem sprzed i po operacji).
 * „Zwolnienie” = liczba wolnych miejsc WZROSŁA (`force` — ręczne „Powiadom listę teraz” — pomija ten warunek
 * i warunek włączonej opcji).
 *
 *  - okno było czynne przed operacją → `keep`: nie przedłużamy i nie skracamy, bez drugiego maila do powiadomionych;
 *  - inaczej → `open`: nowe okno `teraz + hours` (także gdy poprzednie skończyło się wcześniej z braku miejsc).
 */
export function priorityOnRelease(input: {
  hard: boolean;
  enabled?: boolean | null;
  hours?: unknown;
  before: { free: number; waiting: number };
  after: { free: number; waiting: number };
  startedAt?: string | Date | null;
  until?: string | Date | null;
  now: number;
  force?: boolean;
}): PriorityRelease {
  if (!input.hard) return { kind: 'none' };
  if (!input.force && !priorityEnabled(input.enabled)) return { kind: 'none' };
  if (!(input.after.free > 0) || !(input.after.waiting > 0)) return { kind: 'none' };
  if (!input.force && !(input.after.free > input.before.free)) return { kind: 'none' };
  const until = timeOf(input.until);
  const started = timeOf(input.startedAt);
  const activeBefore = Number.isFinite(until) && until > input.now && input.before.free > 0 && input.before.waiting > 0;
  if (activeBefore && !input.force) {
    return { kind: 'keep', startedAt: new Date(Number.isFinite(started) ? started : input.now), until: new Date(until) };
  }
  return { kind: 'open', startedAt: new Date(input.now), until: new Date(input.now + cleanPriorityHours(input.hours) * 3_600_000) };
}

/**
 * Kto dostaje mail „zwolniły się miejsca”: wpisy czekające na liście (także z wygasłym zaproszeniem), które w TYM oknie
 * jeszcze go nie dostały (`priorityNotifiedAt` sprzed początku okna albo puste). Kolejność zgłoszeń (najstarszy pierwszy).
 * Osoby z ważnym zaproszeniem imiennym mają własną rezerwację — nie dostają tego maila.
 */
export function priorityRecipients<T extends SpotEntryLike & { priorityNotifiedAt?: string | Date | null; createdAt?: string | Date | null }>(
  entries: T[],
  windowStartedAt: string | Date | null | undefined,
  now: number,
): T[] {
  const start = timeOf(windowStartedAt);
  return entries
    .filter((e) => {
      if (!spotEntryOnList(e, now)) return false;
      const at = timeOf(e.priorityNotifiedAt);
      return !(Number.isFinite(at) && Number.isFinite(start) && at >= start);
    })
    .sort((a, b) => (timeOf(a.createdAt) || 0) - (timeOf(b.createdAt) || 0));
}

/** Ilu wpisom (czekającym) wysłano mail w bieżącym oknie — liczba do panelu. */
export function priorityNotifiedCount(entries: Array<SpotEntryLike & { priorityNotifiedAt?: string | Date | null }>, windowStartedAt: string | Date | null | undefined, now: number): number {
  const start = timeOf(windowStartedAt);
  if (!Number.isFinite(start)) return 0;
  return entries.filter((e) => spotEntryOnList(e, now) && timeOf(e.priorityNotifiedAt) >= start).length;
}

/** „Okno pierwszeństwa listy do 19.12, 08:15 — wolne 2, powiadomiono 5 osób” (panel, po polsku, czas polski). */
export function priorityLabel(win: PriorityWindow, notified: number): string {
  if (!win.active || !win.until) return '';
  const until = new Date(win.until).toLocaleString('pl-PL', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Warsaw' });
  const n = Math.max(0, Math.trunc(notified));
  const osob = n === 1 ? 'osobę' : n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14) ? 'osoby' : 'osób';
  return `Okno pierwszeństwa listy do ${until} — wolne ${win.listFree}, powiadomiono ${n} ${osob}`;
}

// ── Panel: lista i eksport ──────────────────────────────────────────────────────────────────

export interface SpotEntryRow extends SpotEntryLike {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  countryCode?: string | null;
  phone?: string | null;
  note?: string | null;
  locale?: string | null;
  createdAt: string | Date;
  invitedAt?: string | Date | null;
  inviteCount?: number | null;
  mailStatus?: string | null;
  source?: string | null;
}

/** Etykieta stanu wpisu w panelu (po polsku). */
export function spotEntryStateLabel(state: SpotEntryState): string {
  switch (state) {
    case 'invited': return 'zaproszony — miejsca zarezerwowane';
    case 'expired': return 'zaproszenie wygasło';
    case 'registered': return 'zarejestrowany';
    case 'left': return 'wypisał się sam';
    case 'removed': return 'usunięty przez organizatora';
    default: return 'czeka';
  }
}

/**
 * Kolejność w panelu: najpierw wpisy aktywne w kolejności zgłoszeń (najstarszy pierwszy), potem zakończone
 * (zarejestrowani, wypisani, usunięci) od najnowszych.
 */
export function sortSpotEntries<T extends SpotEntryRow>(entries: T[], now: number): T[] {
  const active = entries.filter((e) => spotEntryActive(e, now)).sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
  const done = entries.filter((e) => !spotEntryActive(e, now)).sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt));
  return [...active, ...done];
}

const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? '' : String(v);
  // ochrona przed formułami w arkuszu (wpis pochodzi od gościa)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Eksport CSV listy oczekujących (średnik, jak pozostałe eksporty panelu). */
export function spotWaitlistCsv(entries: SpotEntryRow[], now: number): string {
  const head = ['Lp.', 'Zgłoszono', 'Stan', 'Imię', 'Nazwisko', 'E-mail', 'Telefon', 'Kraj', 'Osób', 'Dorośli', 'Dzieci', 'Uwaga', 'Język', 'Zaproszono', 'Zaproszenie ważne do', 'Liczba zaproszeń'];
  const iso = (d: string | Date | null | undefined) => (Number.isFinite(timeOf(d)) ? new Date(timeOf(d)).toISOString() : '');
  const rows = sortSpotEntries(entries, now).map((e, i) => [
    i + 1, iso(e.createdAt), spotEntryStateLabel(spotEntryState(e, now)), e.firstName, e.lastName, e.email, e.phone ?? '', e.countryCode ?? '',
    spotEntryPeople(e), Math.max(0, Number(e.adults) || 0), Math.max(0, Number(e.children) || 0), e.note ?? '', e.locale ?? '',
    iso(e.invitedAt), iso(e.inviteExpiresAt), Number(e.inviteCount) || 0,
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(';')).join('\r\n');
}

// ── Panel: „trzymają miejsce bez zadatku od N dni” ──────────────────────────────────────────

export interface UnpaidHolder<T> {
  reg: T;
  people: number;
  /** pełne dni od zapisu */
  days: number;
}

/**
 * Zgłoszenia, które trzymają miejsce, a nie mają żadnej zaksięgowanej wpłaty — od najstarszego.
 * System NIE wygasza ich sam (decyzja właściciela): miejsce zwalnia dopiero anulowanie zgłoszenia przez admina.
 * Zgłoszenia bezpłatne (kwota 0) są pomijane.
 */
export function unpaidHolders<T extends { status?: string | null; createdAt?: string | Date | null; paid?: number | null; total?: number | null; people?: number | null }>(
  regs: T[],
  now: number,
  minDays = 0,
): Array<UnpaidHolder<T>> {
  const out: Array<UnpaidHolder<T>> = [];
  for (const r of regs) {
    if (!spotHolding(r.status) || r.status === 'CONFIRMED') continue;
    if (!(Number(r.total) > 0) || Number(r.paid) > 0) continue;
    const created = timeOf(r.createdAt);
    if (!Number.isFinite(created)) continue;
    const days = Math.max(0, Math.floor((now - created) / 86_400_000));
    if (days < minDays) continue;
    out.push({ reg: r, people: spotPeople(r.people), days });
  }
  return out.sort((a, b) => b.days - a.days);
}

// ── Maile (5 języków) ───────────────────────────────────────────────────────────────────────

const pick = <T,>(lang: SpotLang, v: Record<SpotLang, T>): T => v[lang] ?? v.en;

export function spotMailLang(locale: unknown): SpotLang {
  return locale === 'en' || locale === 'it' || locale === 'ko' || locale === 'zh' ? locale : 'pl';
}

export interface SpotMail {
  subject: string;
  intro: string[];
  button: { label: string; href: string };
  outro: string[];
}

function spotGreeting(lang: SpotLang, name: string): string {
  const n = name.trim();
  return pick(lang, {
    pl: n ? `${n},` : 'Dzień dobry,',
    en: n ? `${n},` : 'Hello,',
    it: n ? `${n},` : 'Buongiorno,',
    ko: n ? `${n}님, 찬미 예수님!` : '찬미 예수님!',
    zh: n ? `${n}，您好！` : '您好！',
  });
}

function spotSignature(lang: SpotLang): string[] {
  return pick(lang, {
    pl: ['Szczęść Boże,', 'ICPE Mission Polska'],
    en: ['God bless,', 'ICPE Mission Poland'],
    it: ['Dio ti benedica,', 'ICPE Mission Polonia'],
    ko: ['주님의 축복을 빕니다.', 'ICPE Mission 폴란드'],
    zh: ['愿天主祝福您！', 'ICPE Mission 波兰'],
  });
}

function spotPeopleLine(lang: SpotLang, adults: number, children: number): string {
  const total = Math.max(1, adults + children);
  return pick(lang, {
    pl: `Liczba osób: ${total} (dorośli: ${adults}, dzieci: ${children}).`,
    en: `Number of people: ${total} (adults: ${adults}, children: ${children}).`,
    it: `Numero di persone: ${total} (adulti: ${adults}, bambini: ${children}).`,
    ko: `인원: ${total}명 (성인 ${adults}명, 어린이 ${children}명).`,
    zh: `人数：${total} 人（成人 ${adults} 人，儿童 ${children} 人）。`,
  });
}

/**
 * Mail „Jesteś na liście oczekujących”. Bez numeru na liście (kolejność może się zmieniać).
 * `link` — osobista strona wpisu (stan + wypisanie się).
 */
export function spotJoinedMail(
  locale: unknown,
  d: {
    firstName: string; eventTitle: string; adults: number; children: number; link: string;
    /** trwa okno pierwszeństwa listy: liczba wolnych miejsc i termin (sformatowany, czas polski) — dopisek o wolnych miejscach */
    priority?: { places: number; until: string } | null;
  },
): SpotMail {
  const lang = spotMailLang(locale);
  const title = d.eventTitle;
  const pr = d.priority && d.priority.places > 0 ? d.priority : null;
  return {
    subject: pick(lang, {
      pl: `Jesteś na liście oczekujących — ${title}`,
      en: `You are on the waiting list — ${title}`,
      it: `Sei in lista d’attesa — ${title}`,
      ko: `대기자 명단에 등록되었습니다 — ${title}`,
      zh: `您已加入候补名单 — ${title}`,
    }),
    intro: [
      spotGreeting(lang, d.firstName),
      '',
      pick(lang, {
        pl: `Wszystkie miejsca na wydarzenie „${title}” są w tej chwili zajęte. Zapisaliśmy Cię na listę oczekujących.`,
        en: `All places for "${title}" are taken at the moment. We have added you to the waiting list.`,
        it: `Al momento tutti i posti per «${title}» sono occupati. Ti abbiamo inserito/a nella lista d’attesa.`,
        ko: `「${title}」의 자리가 현재 모두 찼습니다. 대기자 명단에 등록해 드렸습니다.`,
        zh: `“${title}”目前名额已满。我们已将您加入候补名单。`,
      }),
      spotPeopleLine(lang, d.adults, d.children),
      '',
      pick(lang, {
        pl: 'Gdy zwolni się miejsce, organizator może wysłać Ci osobiste zaproszenie do rejestracji — z linkiem ważnym przez ograniczony czas. Wpis na liście nie jest jeszcze zgłoszeniem i nie gwarantuje miejsca; niczego teraz nie płacisz.',
        en: 'If a place becomes available, the organiser may send you a personal invitation to register, with a link valid for a limited time. Being on the list is not yet a registration and does not guarantee a place; there is nothing to pay now.',
        it: 'Se si libera un posto, l’organizzatore potrà inviarti un invito personale a iscriverti, con un link valido per un tempo limitato. Essere in lista non è ancora un’iscrizione e non garantisce un posto; per ora non c’è nulla da pagare.',
        ko: '자리가 나면 주최 측에서 기간이 정해진 링크가 담긴 개인 신청 초대 메일을 보내 드릴 수 있습니다. 대기자 명단 등록은 아직 신청이 아니며 자리를 보장하지 않습니다. 지금은 결제하실 것이 없습니다.',
        zh: '如有名额空出，主办方可能会向您发送个人报名邀请，其中的链接在限定时间内有效。加入候补名单并不等于报名，也不保证有名额；目前您无需支付任何费用。',
      }),
      pick(lang, {
        pl: 'Cena zostanie ustalona według cennika obowiązującego w dniu rejestracji.',
        en: 'The price will be set according to the price list in force on the day you register.',
        it: 'Il prezzo sarà quello del listino in vigore il giorno dell’iscrizione.',
        ko: '참가비는 신청하시는 날에 적용되는 요금표에 따라 정해집니다.',
        zh: '费用将按您报名当天有效的价目表确定。',
      }),
      '',
      ...(pr ? [spotJoinedPriorityLine(lang, pr), ''] : []),
    ],
    button: {
      label: pick(lang, { pl: 'Mój wpis na liście', en: 'My waiting-list entry', it: 'La mia posizione in lista', ko: '내 대기 등록 보기', zh: '查看我的候补登记' }),
      href: d.link,
    },
    outro: [
      pick(lang, {
        pl: 'Jeśli nie chcesz już czekać, możesz w każdej chwili wypisać się z listy — wystarczy otworzyć powyższy link.',
        en: 'If you no longer wish to wait, you can leave the list at any time — just open the link above.',
        it: 'Se non desideri più attendere, puoi cancellarti dalla lista in qualsiasi momento: basta aprire il link qui sopra.',
        ko: '더 이상 기다리지 않으시려면 위 링크를 열어 언제든지 대기자 명단에서 나가실 수 있습니다.',
        zh: '如果您不想继续等候，可随时打开上方链接退出候补名单。',
      }),
      '',
      ...spotSignature(lang),
    ],
  };
}

/**
 * Mail z zaproszeniem do rejestracji (zwolniło się miejsce). `until` — termin ważności już sformatowany
 * w języku gościa (czas polski); `link` — osobisty link do formularza; `leaveLink` — wypisanie się.
 */
export function spotInviteMail(locale: unknown, d: { firstName: string; eventTitle: string; adults: number; children: number; until: string; link: string; leaveLink: string }): SpotMail {
  const lang = spotMailLang(locale);
  const title = d.eventTitle;
  const places = Math.max(1, d.adults + d.children);
  return {
    subject: pick(lang, {
      pl: `Zwolniło się miejsce — zaproszenie do rejestracji: ${title}`,
      en: `A place is available — invitation to register: ${title}`,
      it: `Si è liberato un posto — invito a iscriverti: ${title}`,
      ko: `자리가 났습니다 — 신청 초대: ${title}`,
      zh: `有名额空出 — 报名邀请：${title}`,
    }),
    intro: [
      spotGreeting(lang, d.firstName),
      '',
      pick(lang, {
        pl: `Zwolniło się miejsce na wydarzenie „${title}”. Jesteś na liście oczekujących, dlatego zapraszamy Cię do rejestracji.`,
        en: `A place has become available for "${title}". You are on the waiting list, so we would like to invite you to register.`,
        it: `Si è liberato un posto per «${title}». Sei in lista d’attesa, perciò ti invitiamo a iscriverti.`,
        ko: `「${title}」에 자리가 났습니다. 대기자 명단에 계시므로 신청하실 수 있도록 초대드립니다.`,
        zh: `“${title}”有名额空出。您在候补名单上，我们诚邀您报名。`,
      }),
      pick(lang, {
        pl: `Liczba miejsc zarezerwowanych dla Ciebie: ${places}. Rezerwacja jest ważna do: ${d.until} (czas polski).`,
        en: `Places reserved for you: ${places}. The reservation is valid until: ${d.until} (Polish time).`,
        it: `Posti riservati per te: ${places}. La prenotazione è valida fino a: ${d.until} (ora polacca).`,
        ko: `회원님을 위해 예약된 자리: ${places}명. 예약 유효 기한: ${d.until} (폴란드 시간).`,
        zh: `为您保留的名额：${places} 个。保留有效期至：${d.until}（波兰时间）。`,
      }),
      '',
      pick(lang, {
        pl: 'Aby skorzystać z zaproszenia, wypełnij przed tym terminem formularz rejestracji (z wyborem zakwaterowania i sposobu płatności). Po terminie rezerwacja wygasa, a Twój wpis wraca na listę oczekujących.',
        en: 'To accept, please complete the registration form (including your choice of accommodation and payment method) before that time. After it, the reservation expires and your entry returns to the waiting list.',
        it: 'Per accettare, compila il modulo di iscrizione (con la scelta dell’alloggio e del metodo di pagamento) entro tale termine. Dopo la scadenza la prenotazione decade e il tuo nominativo torna in lista d’attesa.',
        ko: '초대를 수락하시려면 기한 전에 신청서(숙소와 결제 방법 선택 포함)를 작성해 주세요. 기한이 지나면 예약이 만료되고 대기자 명단으로 돌아갑니다.',
        zh: '如接受邀请，请在此期限前填写报名表（包括选择住宿和付款方式）。逾期后保留的名额将失效，您的登记将回到候补名单。',
      }),
      pick(lang, {
        pl: 'Cena zostanie naliczona według cennika obowiązującego w dniu rejestracji przez ten link, a nie w dniu zapisu na listę oczekujących.',
        en: 'The price will be calculated according to the price list in force on the day you register through this link, not on the day you joined the waiting list.',
        it: 'Il prezzo sarà calcolato secondo il listino in vigore il giorno dell’iscrizione tramite questo link, non il giorno in cui ti sei inserito/a in lista d’attesa.',
        ko: '참가비는 대기자 명단에 등록한 날이 아니라 이 링크로 신청하시는 날에 적용되는 요금표에 따라 계산됩니다.',
        zh: '费用将按您通过此链接报名当天有效的价目表计算，而不是按加入候补名单当天的价目表。',
      }),
      '',
    ],
    button: {
      label: pick(lang, { pl: 'Zarejestruj się', en: 'Register', it: 'Iscriviti', ko: '신청하기', zh: '立即报名' }),
      href: d.link,
    },
    outro: [
      pick(lang, {
        pl: `Jeśli nie możesz wziąć udziału, wypisz się z listy — miejsce szybciej trafi do kolejnej osoby: ${d.leaveLink}`,
        en: `If you cannot take part, please leave the list so the place can go to the next person sooner: ${d.leaveLink}`,
        it: `Se non puoi partecipare, cancellati dalla lista: il posto passerà prima alla persona successiva: ${d.leaveLink}`,
        ko: `참가하실 수 없다면 대기자 명단에서 나가 주세요. 다음 분께 자리가 더 빨리 돌아갑니다: ${d.leaveLink}`,
        zh: `如果您无法参加，请退出候补名单，以便名额尽快留给下一位：${d.leaveLink}`,
      }),
      '',
      ...spotSignature(lang),
    ],
  };
}

/**
 * Treść odmowy 409 `EVENT_FULL` w języku gościa (front pokazuje własne okno wg kodu; to jest tekst zapasowy,
 * m.in. dla integracji). `available` = 0 → komplet; > 0 → zgłoszenie większe niż liczba wolnych miejsc.
 */
export function eventFullMessage(locale: unknown, available: number, requested: number): string {
  const lang = spotMailLang(locale);
  if (available <= 0) {
    return pick(lang, {
      pl: 'Wszystkie miejsca są już zajęte. Możesz zapisać się na listę oczekujących.',
      en: 'All places are taken. You can join the waiting list.',
      it: 'Tutti i posti sono occupati. Puoi iscriverti alla lista d’attesa.',
      ko: '자리가 모두 찼습니다. 대기자 명단에 등록하실 수 있습니다.',
      zh: '名额已满。您可以加入候补名单。',
    });
  }
  return pick(lang, {
    pl: `Liczba wolnych miejsc: ${available}, a zgłaszasz ${requested} os. Zmniejsz liczbę osób albo zapisz całą grupę na listę oczekujących.`,
    en: `Places left: ${available}, but you are registering ${requested} people. Reduce the number of people or put the whole group on the waiting list.`,
    it: `Posti rimasti: ${available}, ma stai iscrivendo ${requested} persone. Riduci il numero di persone oppure inserisci tutto il gruppo in lista d’attesa.`,
    ko: `남은 자리: ${available}명, 신청 인원: ${requested}명. 인원을 줄이시거나 전체 인원을 대기자 명단에 등록해 주세요.`,
    zh: `剩余名额：${available} 个，而您报名的人数为 ${requested} 人。请减少人数，或将全体成员加入候补名单。`,
  });
}

// ── Okno pierwszeństwa listy: teksty (na KOŃCU pliku — nowe pozycje katalogu tłumaczeń dostają kolejne numery,
//    a dotychczasowe `shared:capacity:N` zostają bez zmian) ─────────────────────────────────────────────────

/** Dopisek do maila „Jesteś na liście oczekujących”, gdy trwa okno pierwszeństwa (są wolne miejsca dla listy). */
function spotJoinedPriorityLine(lang: SpotLang, pr: { places: number; until: string }): string {
  return pick(lang, {
    pl: `Uwaga: właśnie teraz są wolne miejsca (${pr.places}) udostępnione najpierw osobom z listy oczekujących — do ${pr.until} (czas polski). To nie jest rezerwacja: decyduje kolejność rejestracji, a cała grupa musi się zmieścić. Formularz rejestracji otworzysz z poniższego linku.`,
    en: `Please note: right now there are places available (${pr.places}) offered first to people on the waiting list — until ${pr.until} (Polish time). This is not a reservation: places go to whoever registers first, and your whole group must fit. You can open the registration form from the link below.`,
    it: `Attenzione: proprio ora ci sono posti liberi (${pr.places}) offerti prima a chi è in lista d’attesa — fino a ${pr.until} (ora polacca). Non è una prenotazione: conta l’ordine di iscrizione e tutto il gruppo deve rientrare nei posti liberi. Puoi aprire il modulo di iscrizione dal link qui sotto.`,
    ko: `안내: 지금 대기자 명단에 계신 분들께 먼저 제공되는 빈자리(${pr.places}명)가 있습니다 — ${pr.until}(폴란드 시간)까지입니다. 이는 예약이 아닙니다. 먼저 신청하시는 분께 자리가 돌아가며, 일행 전체가 빈자리 안에 들어가야 합니다. 아래 링크에서 신청서를 여실 수 있습니다.`,
    zh: `请注意：目前有空余名额（${pr.places} 个）优先提供给候补名单上的人，截止时间为 ${pr.until}（波兰时间）。这不是保留名额：先报名者先得，并且您的全体成员必须都能安排得下。您可以通过下方链接打开报名表。`,
  });
}

/**
 * Mail „Zwolniły się miejsca” — okno pierwszeństwa listy oczekujących (do WSZYSTKICH czekających naraz).
 * To NIE jest rezerwacja: kto pierwszy się zarejestruje, ten ma miejsce. `places` — liczba wolnych miejsc w chwili
 * wysyłki; `until` — koniec pierwszeństwa, już sformatowany w języku gościa (czas polski); `link` — osobisty link
 * do formularza; `leaveLink` — wypisanie się z listy.
 */
export function spotPriorityMail(locale: unknown, d: { firstName: string; eventTitle: string; adults: number; children: number; places: number; until: string; link: string; leaveLink: string }): SpotMail {
  const lang = spotMailLang(locale);
  const title = d.eventTitle;
  const places = Math.max(1, Math.trunc(Number(d.places) || 0));
  const group = Math.max(1, d.adults + d.children);
  return {
    subject: pick(lang, {
      pl: `Zwolniły się miejsca — ${title}`,
      en: `Places have become available — ${title}`,
      it: `Si sono liberati dei posti — ${title}`,
      ko: `자리가 났습니다 — ${title}`,
      zh: `有名额空出 — ${title}`,
    }),
    intro: [
      spotGreeting(lang, d.firstName),
      '',
      pick(lang, {
        pl: `Na wydarzenie „${title}” zwolniły się miejsca. Liczba wolnych miejsc w tej chwili: ${places}. Jesteś na liście oczekujących, dlatego dowiadujesz się o tym przed otwarciem tych miejsc dla wszystkich.`,
        en: `Places have become available for "${title}". Places free at the moment: ${places}. You are on the waiting list, so you are hearing about this before these places are opened to everyone.`,
        it: `Si sono liberati dei posti per «${title}». Posti liberi in questo momento: ${places}. Sei in lista d’attesa, perciò lo sai prima che questi posti vengano aperti a tutti.`,
        ko: `「${title}」에 자리가 났습니다. 현재 빈자리: ${places}명. 대기자 명단에 계시므로 이 자리가 모든 분께 공개되기 전에 먼저 알려 드립니다.`,
        zh: `“${title}”有名额空出。目前空余名额：${places} 个。您在候补名单上，因此在这些名额向所有人开放之前，我们先通知您。`,
      }),
      pick(lang, {
        pl: 'To nie jest rezerwacja. Tę wiadomość dostały jednocześnie wszystkie osoby z listy oczekujących — miejsce otrzymuje ten, kto pierwszy wypełni formularz rejestracji.',
        en: 'This is not a reservation. Everyone on the waiting list has received this message at the same time — a place goes to whoever completes the registration form first.',
        it: 'Non è una prenotazione. Questo messaggio è stato inviato contemporaneamente a tutte le persone in lista d’attesa: il posto va a chi compila per primo il modulo di iscrizione.',
        ko: '이는 예약이 아닙니다. 이 안내는 대기자 명단의 모든 분께 동시에 발송되었으며, 신청서를 먼저 작성하시는 분께 자리가 돌아갑니다.',
        zh: '这不是保留名额。候补名单上的所有人都同时收到了这封邮件——先填写报名表者先得。',
      }),
      '',
      pick(lang, {
        pl: `Pierwszeństwo osób z listy oczekujących trwa do: ${d.until} (czas polski). Po tym terminie wolne miejsca będą dostępne dla wszystkich.`,
        en: `Priority for people on the waiting list lasts until: ${d.until} (Polish time). After that, any places still free will be available to everyone.`,
        it: `La precedenza per chi è in lista d’attesa dura fino a: ${d.until} (ora polacca). Dopo tale termine i posti ancora liberi saranno disponibili per tutti.`,
        ko: `대기자 명단에 계신 분들의 우선 신청 기한: ${d.until} (폴란드 시간). 그 이후에는 남은 자리가 모든 분께 공개됩니다.`,
        zh: `候补名单人员的优先报名截止时间：${d.until}（波兰时间）。此后，剩余名额将向所有人开放。`,
      }),
      pick(lang, {
        pl: `Twój wpis na liście: ${group} os. Zgłoszenie jest przyjmowane tylko w całości — cała grupa musi zmieścić się w wolnych miejscach. Jeśli się nie zmieści, Twój wpis zostaje na liście oczekujących.`,
        en: `Your waiting-list entry: ${group} people. A registration is accepted only as a whole — your entire group must fit into the free places. If it does not, your entry stays on the waiting list.`,
        it: `La tua richiesta in lista: ${group} persone. L’iscrizione viene accettata solo per intero: tutto il gruppo deve rientrare nei posti liberi. In caso contrario resti in lista d’attesa.`,
        ko: `대기 등록 인원: ${group}명. 신청은 전체 인원으로만 접수됩니다 — 일행 전체가 빈자리 안에 들어가야 합니다. 들어가지 않으면 대기자 명단에 그대로 남습니다.`,
        zh: `您的候补登记人数：${group} 人。报名只能整体受理——您的全体成员必须都能安排在空余名额内。否则您的登记将保留在候补名单上。`,
      }),
      pick(lang, {
        pl: 'Cena zostanie naliczona według cennika obowiązującego w dniu rejestracji, a nie w dniu zapisu na listę oczekujących.',
        en: 'The price will be calculated according to the price list in force on the day you register, not on the day you joined the waiting list.',
        it: 'Il prezzo sarà calcolato secondo il listino in vigore il giorno dell’iscrizione, non il giorno in cui ti sei inserito/a in lista d’attesa.',
        ko: '참가비는 대기자 명단에 등록한 날이 아니라 신청하시는 날에 적용되는 요금표에 따라 계산됩니다.',
        zh: '费用将按您报名当天有效的价目表计算，而不是按加入候补名单当天的价目表。',
      }),
      '',
    ],
    button: {
      label: pick(lang, { pl: 'Zarejestruj się', en: 'Register', it: 'Iscriviti', ko: '신청하기', zh: '立即报名' }),
      href: d.link,
    },
    outro: [
      pick(lang, {
        pl: `Jeśli nie chcesz już czekać na miejsce, możesz wypisać się z listy: ${d.leaveLink}`,
        en: `If you no longer wish to wait for a place, you can leave the list: ${d.leaveLink}`,
        it: `Se non desideri più attendere un posto, puoi cancellarti dalla lista: ${d.leaveLink}`,
        ko: `더 이상 자리를 기다리지 않으시려면 대기자 명단에서 나가실 수 있습니다: ${d.leaveLink}`,
        zh: `如果您不想继续等候名额，可以退出候补名单：${d.leaveLink}`,
      }),
      '',
      ...spotSignature(lang),
    ],
  };
}
