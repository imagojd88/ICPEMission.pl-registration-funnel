/**
 * „Karta Uczestnika” — plan: docs/24-plan-karta-uczestnika.md.
 *
 * Jedna karta na ZGŁOSZENIE (link /z/:token), w niej sekcje osób. Ten plik trzyma logikę wspólną dla
 * lejka/strony gościa, panelu, API i testów: konfigurację per event (tabela `EventCard`), odcinki podróży,
 * prośbę o transport, obywatelstwo i paszport obcokrajowców, status diet, termin umowny i kompletność.
 *
 * Decyzje Jacka (18.12.2026):
 *  - D7: termin karty (dla UIM 31.07.2027) jest UMOWNY — przypomnienia i „brakuje”, bez blokady edycji;
 *  - D8: dane podróży to informacja dla organizatora + prośba „Please arrange my airport transport”
 *        (później serwis partnerski z linkiem afiliacyjnym) — bez kursów i cen transferu;
 *  - D9: paszport tylko od obcokrajowców (obywatelstwo inne niż polskie).
 *
 * PRYWATNOŚĆ: numer paszportu nigdy nie przechodzi przez ten plik w postaci jawnej poza walidacją wejścia
 * i maskowaniem; szyfrowanie jest w API (`api/src/card/card-crypto.ts`). Dane karty nie trafiają do analityki.
 *
 * Plik bez importów wykonywalnych (lustro w `api/src/_shared/`).
 */

export const CARD_LANGS = ['pl', 'en', 'it', 'ko', 'zh'] as const;
export type CardLang = (typeof CARD_LANGS)[number];
export type CardText = Partial<Record<CardLang, string>>;

export const CARD_LIMITS = {
  airports: 8,
  legs: 12,
  note: 500,
  label: 120,
  purpose: 600,
  discounts: 12,
  place: 120,
  carrier: 60,
  partnerUrl: 500,
} as const;

export type TravelDirection = 'ARRIVAL' | 'DEPARTURE';
export type TravelMode = 'PLANE' | 'TRAIN' | 'BUS' | 'CAR' | 'OTHER';
export type TransportHelp = 'NONE' | 'REQUESTED' | 'HANDLED';
export type DietStatus = 'PENDING' | 'ACCEPTED' | 'NEEDS_CONTACT';
export type PassportField = 'number' | 'issuingCountry' | 'expiresOn' | 'nameAsInDoc' | 'birthDate';

export const TRAVEL_DIRECTIONS: TravelDirection[] = ['ARRIVAL', 'DEPARTURE'];
export const TRAVEL_MODES: TravelMode[] = ['PLANE', 'TRAIN', 'BUS', 'CAR', 'OTHER'];
export const TRANSPORT_HELP: TransportHelp[] = ['NONE', 'REQUESTED', 'HANDLED'];
export const DIET_STATUSES: DietStatus[] = ['PENDING', 'ACCEPTED', 'NEEDS_CONTACT'];
export const PASSPORT_FIELDS: PassportField[] = ['number', 'issuingCountry', 'expiresOn', 'nameAsInDoc', 'birthDate'];
/** Pola paszportu zawsze zbierane, gdy sekcja jest włączona. */
export const PASSPORT_REQUIRED_FIELDS: PassportField[] = ['number'];

export interface CardAirport {
  /** kod IATA (3 wielkie litery), np. KRK */
  code: string;
  label: CardText;
}

export interface CardDiscountDef {
  id: string;
  label: CardText;
  kind: 'pct' | 'amount';
  value: number;
  fundedBy: 'organizer' | 'donation_pool';
}

export interface CardConfig {
  version: 1;
  /** termin UMOWNY (RRRR-MM-DD, czas polski, włącznie) — przypomnienia i „brakuje”, bez blokady edycji (D7) */
  dueDate?: string;
  /** dni przed terminem, w których idą przypomnienia (np. [14, 3]) */
  reminderDaysBefore?: number[];
  travel: {
    enabled: boolean;
    /** czego wymaga kompletność: nic / przyjazd / przyjazd i wyjazd */
    required: 'none' | 'arrival' | 'both';
    airports: CardAirport[];
    transportHelp: {
      enabled: boolean;
      /** link afiliacyjny serwisu partnerskiego (https) — puste do czasu wyboru serwisu */
      partnerUrl?: string;
      partnerLabel?: CardText;
    };
  };
  documents: {
    enabled: boolean;
    /** v1: tylko obcokrajowcy (D9) */
    who: 'foreigners';
    required: boolean;
    fields: PassportField[];
    /** po co zbieramy — pokazywane gościowi przy sekcji */
    purpose: CardText;
    retentionDaysAfterEvent: number;
  };
  diets: {
    review: boolean;
    /** twardy termin zmian diety (opcjonalny; ośrodek potrzebuje liczby porcji) */
    editableUntil?: string;
  };
  room: {
    /** od kiedy gość widzi przydzielony pokój (RRRR-MM-DD); brak = nie widzi */
    showToGuestFrom?: string;
    mailOnPublish: boolean;
  };
  notes: { enabled: boolean };
  discounts: CardDiscountDef[];
}

// ── pomocnicze ──────────────────────────────────────────────────────────────────────────────

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LOCAL_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const ISO2_RE = /^[A-Z]{2}$/;
const IATA_RE = /^[A-Z]{3}$/;

/** Prawdziwa data kalendarzowa RRRR-MM-DD. */
export function isCardDate(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = DATE_RE.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

/** Czas lokalny „RRRR-MM-DDTGG:MM” (godzina z biletu, bez strefy). */
export function isLocalTime(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = LOCAL_TIME_RE.exec(v);
  if (!m) return false;
  if (!isCardDate(`${m[1]}-${m[2]}-${m[3]}`)) return false;
  const h = Number(m[4]);
  const mi = Number(m[5]);
  return h >= 0 && h <= 23 && mi >= 0 && mi <= 59;
}

function cleanLine(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v.replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanMultiline(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}

function cleanText(v: unknown, max: number): CardText {
  const out: CardText = {};
  if (typeof v === 'string') {
    const s = cleanLine(v, max);
    if (s) out.pl = s;
    return out;
  }
  if (!isObj(v)) return out;
  for (const l of CARD_LANGS) {
    const s = cleanLine(v[l], max);
    if (s) out[l] = s;
  }
  return out;
}

function cleanIso2(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim().toUpperCase();
  return ISO2_RE.test(s) ? s : null;
}

/** Tekst w języku gościa; zapas: język → EN → PL → pierwszy niepusty. */
export function pickCardText(t: CardText | string | null | undefined, lang: string | null | undefined): string {
  if (typeof t === 'string') return t;
  if (!t) return '';
  const l = String(lang ?? '').slice(0, 2).toLowerCase() as CardLang;
  const direct = t[l];
  if (direct && direct.trim()) return direct;
  if (t.en && t.en.trim()) return t.en;
  if (t.pl && t.pl.trim()) return t.pl;
  for (const k of CARD_LANGS) {
    const v = t[k];
    if (v && v.trim()) return v;
  }
  return '';
}

/** Dzisiejsza data w czasie polskim (RRRR-MM-DD). */
export function cardToday(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Bezpieczny link partnera: tylko https, bez danych logowania w adresie. */
export function isSafePartnerUrl(v: unknown): v is string {
  if (typeof v !== 'string' || !v.trim() || v.length > CARD_LIMITS.partnerUrl) return false;
  try {
    const u = new URL(v.trim());
    return u.protocol === 'https:' && !u.username && !u.password && !!u.hostname && u.hostname.includes('.');
  } catch {
    return false;
  }
}

// ── konfiguracja ────────────────────────────────────────────────────────────────────────────

export function emptyCardConfig(): CardConfig {
  return {
    version: 1,
    travel: { enabled: false, required: 'none', airports: [], transportHelp: { enabled: false } },
    documents: { enabled: false, who: 'foreigners', required: false, fields: ['number'], purpose: {}, retentionDaysAfterEvent: 30 },
    diets: { review: false },
    room: { mailOnPublish: false },
    notes: { enabled: false },
    discounts: [],
  };
}

/**
 * Porządkuje konfigurację z panelu / bazy: znane pola, 5 języków, limity, poprawne daty i kody.
 * Uwagi (po polsku) w `problems`. Funkcja idempotentna.
 */
export function normalizeCardConfig(raw: unknown): { config: CardConfig; problems: string[] } {
  const problems: string[] = [];
  const c = emptyCardConfig();
  if (!isObj(raw)) return { config: c, problems };

  if (raw.dueDate !== undefined && raw.dueDate !== null && raw.dueDate !== '') {
    if (isCardDate(raw.dueDate)) c.dueDate = raw.dueDate;
    else problems.push('Termin karty ma niepoprawną datę — pominięto.');
  }
  if (Array.isArray(raw.reminderDaysBefore)) {
    const days = [...new Set(raw.reminderDaysBefore.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n <= 120))]
      .sort((a, b) => b - a)
      .slice(0, 4);
    if (days.length) c.reminderDaysBefore = days;
  }

  // podróż
  const t = isObj(raw.travel) ? raw.travel : {};
  c.travel.enabled = t.enabled === true;
  c.travel.required = t.required === 'arrival' || t.required === 'both' ? t.required : 'none';
  if (Array.isArray(t.airports)) {
    const seen = new Set<string>();
    for (const a of t.airports) {
      if (!isObj(a)) continue;
      const code = typeof a.code === 'string' ? a.code.trim().toUpperCase() : '';
      if (!IATA_RE.test(code)) {
        problems.push(`Lotnisko „${String(a.code ?? '')}” — kod musi mieć 3 litery (np. KRK); pominięto.`);
        continue;
      }
      if (seen.has(code)) continue;
      if (c.travel.airports.length >= CARD_LIMITS.airports) {
        problems.push(`Za dużo lotnisk — zapisano pierwsze ${CARD_LIMITS.airports}.`);
        break;
      }
      seen.add(code);
      c.travel.airports.push({ code, label: cleanText(a.label, CARD_LIMITS.label) });
    }
  }
  const th = isObj(t.transportHelp) ? t.transportHelp : {};
  c.travel.transportHelp.enabled = th.enabled === true;
  if (th.partnerUrl !== undefined && th.partnerUrl !== null && th.partnerUrl !== '') {
    if (isSafePartnerUrl(th.partnerUrl)) c.travel.transportHelp.partnerUrl = (th.partnerUrl as string).trim();
    else problems.push('Link serwisu partnerskiego musi zaczynać się od https:// — pominięto.');
  }
  const pl = cleanText(th.partnerLabel, CARD_LIMITS.label);
  if (Object.keys(pl).length) c.travel.transportHelp.partnerLabel = pl;
  if (!c.travel.enabled && c.travel.required !== 'none') c.travel.required = 'none';

  // paszport
  const d = isObj(raw.documents) ? raw.documents : {};
  c.documents.enabled = d.enabled === true;
  c.documents.required = d.required === true;
  if (Array.isArray(d.fields)) {
    const f = PASSPORT_FIELDS.filter((k) => (d.fields as unknown[]).includes(k));
    c.documents.fields = [...new Set<PassportField>([...PASSPORT_REQUIRED_FIELDS, ...f])].sort(
      (a, b) => PASSPORT_FIELDS.indexOf(a) - PASSPORT_FIELDS.indexOf(b),
    );
  }
  c.documents.purpose = cleanText(d.purpose, CARD_LIMITS.purpose);
  const ret = Number(d.retentionDaysAfterEvent);
  if (Number.isInteger(ret) && ret >= 0 && ret <= 365) c.documents.retentionDaysAfterEvent = ret;
  else if (d.retentionDaysAfterEvent !== undefined) problems.push('Czas przechowywania paszportów: 0–365 dni — ustawiono 30.');
  if (c.documents.enabled && !Object.keys(c.documents.purpose).length) {
    problems.push('Sekcja paszportu nie ma opisu „po co zbieramy” — uzupełnij przed udostępnieniem gościom.');
  }

  // diety
  const di = isObj(raw.diets) ? raw.diets : {};
  c.diets.review = di.review === true;
  if (di.editableUntil !== undefined && di.editableUntil !== null && di.editableUntil !== '') {
    if (isCardDate(di.editableUntil)) c.diets.editableUntil = di.editableUntil;
    else problems.push('Termin zmian diet ma niepoprawną datę — pominięto (brak terminu).');
  }

  // pokój
  const r = isObj(raw.room) ? raw.room : {};
  if (r.showToGuestFrom !== undefined && r.showToGuestFrom !== null && r.showToGuestFrom !== '') {
    if (isCardDate(r.showToGuestFrom)) c.room.showToGuestFrom = r.showToGuestFrom;
    else problems.push('Data publikacji pokoi jest niepoprawna — pominięto (pokoje ukryte).');
  }
  c.room.mailOnPublish = r.mailOnPublish === true;

  c.notes.enabled = isObj(raw.notes) && raw.notes.enabled === true;

  // katalog zniżek
  if (Array.isArray(raw.discounts)) {
    const used = new Set<string>();
    for (const x of raw.discounts) {
      if (!isObj(x)) continue;
      if (c.discounts.length >= CARD_LIMITS.discounts) {
        problems.push(`Za dużo zniżek w katalogu — zapisano pierwsze ${CARD_LIMITS.discounts}.`);
        break;
      }
      const id = typeof x.id === 'string' ? x.id.trim().toLowerCase() : '';
      if (!ID_RE.test(id) || used.has(id)) {
        problems.push(`Zniżka „${String(x.id ?? '')}” — niepoprawny lub powtórzony identyfikator; pominięto.`);
        continue;
      }
      const label = cleanText(x.label, CARD_LIMITS.label);
      if (!Object.keys(label).length) {
        problems.push(`Zniżka „${id}” nie ma nazwy — pominięto.`);
        continue;
      }
      const kind = x.kind === 'amount' ? 'amount' : 'pct';
      const value = Math.round(Number(x.value) * 100) / 100;
      if (!Number.isFinite(value) || value <= 0 || (kind === 'pct' && value > 100)) {
        problems.push(`Zniżka „${id}” — niepoprawna wartość; pominięto.`);
        continue;
      }
      used.add(id);
      c.discounts.push({ id, label, kind, value, fundedBy: x.fundedBy === 'donation_pool' ? 'donation_pool' : 'organizer' });
    }
  }
  return { config: c, problems };
}

/** Czy karta ma w tym evencie cokolwiek do uzupełnienia przez gościa (sekcje poza noclegiem i płatnościami). */
export function cardHasGuestSections(config: CardConfig | null | undefined): boolean {
  if (!config) return false;
  return config.travel.enabled || config.documents.enabled || config.diets.review;
}

/**
 * Wersja dla gościa: bez zniżek (ich nazwy gość widzi tylko przy swoim zgłoszeniu) i bez ustawień wewnętrznych.
 */
export function publicCardConfig(config: CardConfig | null | undefined) {
  const c = normalizeCardConfig(config ?? null).config;
  return {
    dueDate: c.dueDate ?? null,
    travel: c.travel.enabled
      ? {
          required: c.travel.required,
          airports: c.travel.airports,
          transportHelp: c.travel.transportHelp.enabled
            ? { partnerUrl: c.travel.transportHelp.partnerUrl ?? null, partnerLabel: c.travel.transportHelp.partnerLabel ?? null }
            : null,
        }
      : null,
    documents: c.documents.enabled
      ? { required: c.documents.required, fields: c.documents.fields, purpose: c.documents.purpose, retentionDaysAfterEvent: c.documents.retentionDaysAfterEvent }
      : null,
    diets: { review: c.diets.review, editableUntil: c.diets.editableUntil ?? null },
  };
}

/** Konfiguracja startowa dla United In Mission (22–27.08.2027, h2o Kiczyce). */
export const UIM_CARD_PRESET: CardConfig = {
  version: 1,
  dueDate: '2027-07-31',
  reminderDaysBefore: [14, 3],
  travel: {
    enabled: true,
    required: 'both',
    airports: [
      { code: 'KRK', label: { pl: 'Kraków-Balice (KRK)', en: 'Kraków Airport (KRK)', it: 'Aeroporto di Cracovia (KRK)', ko: '크라쿠프 공항 (KRK)', zh: '克拉科夫机场 (KRK)' } },
      { code: 'KTW', label: { pl: 'Katowice-Pyrzowice (KTW)', en: 'Katowice Airport (KTW)', it: 'Aeroporto di Katowice (KTW)', ko: '카토비체 공항 (KTW)', zh: '卡托维兹机场 (KTW)' } },
    ],
    transportHelp: { enabled: true },
  },
  documents: {
    enabled: true,
    who: 'foreigners',
    required: true,
    fields: ['number', 'issuingCountry', 'expiresOn', 'nameAsInDoc'],
    purpose: {
      pl: 'Dane paszportu zbieramy wyłącznie od gości z zagranicy, na potrzeby zameldowania w ośrodku. Widzą je tylko organizatorzy; usuniemy je 30 dni po rekolekcjach.',
      en: 'We collect passport details only from guests from abroad, for check-in at the retreat centre. Only the organisers can see them; we will delete them 30 days after the retreat.',
      it: 'Raccogliamo i dati del passaporto solo dagli ospiti dall’estero, per la registrazione presso il centro. Li vedono solo gli organizzatori; li cancelleremo 30 giorni dopo il ritiro.',
      ko: '여권 정보는 해외에서 오시는 분들께만, 피정 센터 체크인을 위해 받습니다. 주최 측만 열람할 수 있으며 피정 종료 30일 후 삭제됩니다.',
      zh: '我们仅向海外来宾收集护照信息，用于在避静中心办理入住。只有组织者可以查看；避静结束30天后我们将删除这些信息。',
    },
    retentionDaysAfterEvent: 30,
  },
  diets: { review: true },
  room: { mailOnPublish: true },
  notes: { enabled: true },
  discounts: [],
};

// ── termin umowny (D7) ──────────────────────────────────────────────────────────────────────

export type CardDueState = 'none' | 'open' | 'soon' | 'overdue';

/** Stan terminu umownego: brak / trwa / „wkrótce” (≤ 14 dni) / minął. Nic nie blokuje. */
export function cardDueState(config: Pick<CardConfig, 'dueDate'> | null | undefined, today: string = cardToday()): CardDueState {
  const due = config?.dueDate;
  if (!due || !isCardDate(due)) return 'none';
  if (today > due) return 'overdue';
  const days = (Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000;
  return days <= 14 ? 'soon' : 'open';
}

export function isAfterCardDue(config: Pick<CardConfig, 'dueDate'> | null | undefined, today: string = cardToday()): boolean {
  return cardDueState(config, today) === 'overdue';
}

export type CardGuestLock = 'CANCELLED' | 'ENDED' | null;

/**
 * Czy gość może edytować dane karty (podróż, obywatelstwo, paszport). Termin umowny NIE blokuje (D7);
 * opłacenie zgłoszenia i rozpoczęcie wydarzenia też nie (zmiana lotu powrotnego w trakcie rekolekcji).
 * Blokują tylko: anulowanie zgłoszenia i koniec wydarzenia (`eventEndDate` = RRRR-MM-DD ostatniego dnia).
 */
export function cardGuestLock(registrationStatus: string | null | undefined, eventEndDate: string | null | undefined, today: string = cardToday()): CardGuestLock {
  if (String(registrationStatus ?? '').toUpperCase() === 'CANCELLED') return 'CANCELLED';
  if (eventEndDate && isCardDate(eventEndDate) && today > eventEndDate) return 'ENDED';
  return null;
}

/** Twardy termin zmian diety (opcjonalny) — po nim gość nie zmienia diety sam. */
export function dietOpenForGuest(config: Pick<CardConfig, 'diets'> | null | undefined, today: string = cardToday()): boolean {
  const u = config?.diets?.editableUntil;
  return !u || today <= u;
}

/** Czy gość widzi już przydzielony pokój. */
export function roomVisibleToGuest(config: Pick<CardConfig, 'room'> | null | undefined, today: string = cardToday()): boolean {
  const f = config?.room?.showToGuestFrom;
  return !!f && today >= f;
}

// ── obywatelstwo i paszport (D9) ────────────────────────────────────────────────────────────

/** Podpowiedź obywatelstwa: kraj zamieszkania ze zgłoszenia (gość poprawia, gdy trzeba). */
export function suggestCitizenship(registrationCountry: unknown): string | null {
  return cleanIso2(registrationCountry);
}

export function cleanCitizenship(v: unknown): string | null {
  return cleanIso2(v);
}

/**
 * Czy od tej osoby zbieramy paszport.
 *  - `passportRequested === true` → tak (wyjątek ustawiony przez admina),
 *  - `passportRequested === false` → nie,
 *  - inaczej: obywatelstwo podane i inne niż PL (podwójne z polskim = wpisujemy PL).
 * `null` obywatelstwa = jeszcze nie wiadomo → nie zbieramy, ale kompletność wymaga odpowiedzi o obywatelstwo.
 */
export function needsPassport(
  p: { citizenship?: string | null; passportRequested?: boolean | null },
  config?: Pick<CardConfig, 'documents'> | null,
): boolean {
  if (config && !config.documents.enabled) return false;
  if (p.passportRequested === true) return true;
  if (p.passportRequested === false) return false;
  const c = cleanIso2(p.citizenship);
  return !!c && c !== 'PL';
}

export interface PassportInput {
  number?: string;
  issuingCountry?: string;
  expiresOn?: string;
  nameAsInDoc?: string;
  birthDate?: string;
}

export interface PassportClean {
  /** numer znormalizowany (wielkie litery, bez spacji i myślników); szyfruje go API */
  number: string;
  last4: string;
  issuingCountry: string | null;
  expiresOn: string | null;
  nameAsInDoc: string | null;
  birthDate: string | null;
}

export type PassportError = 'NUMBER' | 'ISSUING_COUNTRY' | 'EXPIRES_ON' | 'NAME' | 'BIRTH_DATE' | 'MISSING';

/** Litery alfabetu łacińskiego (także ze znakami diakrytycznymi), spacje, myślnik, apostrof, kropka. */
const LATIN_NAME_RE = /^[\p{Script=Latin}][\p{Script=Latin}\s'’.\-]{0,119}$/u;

/** Normalizacja numeru paszportu: 5–20 znaków A–Z / 0–9 po usunięciu spacji i myślników. */
export function normalizePassportNumber(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.toUpperCase().replace(/[\s\-–.]/g, '');
  return /^[A-Z0-9]{5,20}$/.test(s) ? s : null;
}

/** „•••• 4821” — jedyna postać numeru pokazywana gościowi i w panelu bez odsłonięcia. */
export function maskPassport(last4: string | null | undefined): string {
  const l = String(last4 ?? '').slice(-4);
  return l ? `•••• ${l}` : '';
}

/**
 * Walidacja danych paszportu przysłanych przez gościa lub admina. Sprawdza tylko pola włączone w konfiguracji;
 * pola spoza konfiguracji są odrzucane (nie zbieramy więcej, niż ustalono).
 */
export function validatePassport(
  raw: unknown,
  fields: PassportField[],
  today: string = cardToday(),
): { ok: true; value: PassportClean } | { ok: false; errors: PassportError[] } {
  const r = isObj(raw) ? raw : {};
  const errors: PassportError[] = [];
  const number = normalizePassportNumber(r.number);
  if (!number) errors.push(r.number ? 'NUMBER' : 'MISSING');
  let issuingCountry: string | null = null;
  if (fields.includes('issuingCountry') && r.issuingCountry) {
    issuingCountry = cleanIso2(r.issuingCountry);
    if (!issuingCountry) errors.push('ISSUING_COUNTRY');
  }
  let expiresOn: string | null = null;
  if (fields.includes('expiresOn') && r.expiresOn) {
    if (isCardDate(r.expiresOn) && r.expiresOn >= today) expiresOn = r.expiresOn;
    else errors.push('EXPIRES_ON');
  }
  let nameAsInDoc: string | null = null;
  if (fields.includes('nameAsInDoc') && r.nameAsInDoc) {
    const n = cleanLine(r.nameAsInDoc, 120);
    if (LATIN_NAME_RE.test(n)) nameAsInDoc = n;
    else errors.push('NAME');
  }
  let birthDate: string | null = null;
  if (fields.includes('birthDate') && r.birthDate) {
    if (isCardDate(r.birthDate) && r.birthDate <= today && r.birthDate >= '1900-01-01') birthDate = r.birthDate;
    else errors.push('BIRTH_DATE');
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: { number: number!, last4: number!.slice(-4), issuingCountry, expiresOn, nameAsInDoc, birthDate } };
}

/** Paszport ważny krócej niż do końca wydarzenia → ostrzeżenie (nie błąd). */
export function passportExpiresBeforeEvent(expiresOn: string | null | undefined, eventEndDate: string | null | undefined): boolean {
  return !!expiresOn && !!eventEndDate && isCardDate(expiresOn) && isCardDate(eventEndDate) && expiresOn < eventEndDate;
}

// ── diety ───────────────────────────────────────────────────────────────────────────────────

export function cleanDietStatus(v: unknown): DietStatus | null {
  return typeof v === 'string' && (DIET_STATUSES as string[]).includes(v) ? (v as DietStatus) : null;
}

const dietKey = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Status diety po zmianie treści.
 *  - brak diety → null (nie ma czego akceptować),
 *  - treść bez zmian → status bez zmian,
 *  - nowa / zmieniona treść → PENDING, gdy event wymaga akceptacji; inaczej null.
 * Zmiana przez ADMINA (`by: 'admin'`) z `accept: true` → od razu ACCEPTED.
 */
export function nextDietStatus(
  prevDietary: unknown,
  nextDietary: unknown,
  prevStatus: unknown,
  review: boolean,
  by: 'guest' | 'admin' = 'guest',
  accept = false,
): DietStatus | null {
  if (!dietKey(nextDietary)) return null;
  if (by === 'admin' && accept) return 'ACCEPTED';
  if (dietKey(prevDietary) === dietKey(nextDietary)) return cleanDietStatus(prevStatus) ?? (review ? 'PENDING' : null);
  return review ? 'PENDING' : null;
}

// ── podróż ──────────────────────────────────────────────────────────────────────────────────

export interface TransportNeeds {
  childSeats?: number;
  boosters?: number;
  bigLuggage?: number;
  wheelchair?: boolean;
}

export interface TravelLegData {
  /** id zapisanego odcinka (przy edycji); nowy odcinek bez id */
  id?: string;
  direction: TravelDirection;
  mode: TravelMode;
  /** kod lotniska z listy eventu albo „OTHER” (wtedy `fromPlace`/`note` opisuje miejsce) */
  airport: string | null;
  carrier: string | null;
  flightNo: string | null;
  fromPlace: string | null;
  localTime: string;
  /** puste = całe zgłoszenie */
  participantIds: string[];
  transportHelp: TransportHelp;
  transportPersons: number | null;
  transportNeeds: TransportNeeds | null;
  note: string | null;
}

export type TravelLegError = 'DIRECTION' | 'MODE' | 'TIME' | 'AIRPORT' | 'FLIGHT_NO' | 'PARTICIPANTS' | 'PERSONS' | 'TOO_MANY';

/** „lo3921” / „LO-3921” / „LO 3921” → „LO 3921”; zwraca null, gdy nie wygląda na numer lotu. */
export function normalizeFlightNo(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.toUpperCase().replace(/[\s\-]/g, '');
  const m = /^([A-Z0-9]{2}[A-Z]?)(\d{1,4}[A-Z]?)$/.exec(s);
  if (!m) return null;
  // Kod linii musi zawierać literę (np. „W6”, „FR”, „LH”) — same cyfry to nie numer lotu.
  if (!/[A-Z]/.test(m[1])) return null;
  return `${m[1]} ${m[2]}`;
}

function cleanNeeds(v: unknown): TransportNeeds | null {
  if (!isObj(v)) return null;
  const n = (x: unknown) => {
    const k = Math.floor(Number(x));
    return Number.isFinite(k) && k > 0 ? Math.min(k, 20) : 0;
  };
  const out: TransportNeeds = {};
  if (n(v.childSeats)) out.childSeats = n(v.childSeats);
  if (n(v.boosters)) out.boosters = n(v.boosters);
  if (n(v.bigLuggage)) out.bigLuggage = n(v.bigLuggage);
  if (v.wheelchair === true) out.wheelchair = true;
  return Object.keys(out).length ? out : null;
}

/**
 * Porządkuje listę odcinków przysłaną przez gościa (cała lista naraz — zapis idempotentny).
 * `participantIds` muszą należeć do zgłoszenia; lista wszystkich osób = pusta lista (całe zgłoszenie).
 * Stan prośby o transport: gość może ustawić tylko NONE ↔ REQUESTED; HANDLED ustawia admin i zostaje,
 * dopóki gość nie zmieni czasu/lotu/lotniska (wtedy wraca na REQUESTED — patrz `mergeLegForGuest`).
 */
export function normalizeTravelLegs(
  raw: unknown,
  registrationParticipantIds: string[],
  config: Pick<CardConfig, 'travel'>,
): { ok: true; legs: TravelLegData[] } | { ok: false; errors: Array<{ index: number; error: TravelLegError }> } {
  const src = Array.isArray(raw) ? raw : [];
  const errors: Array<{ index: number; error: TravelLegError }> = [];
  if (src.length > CARD_LIMITS.legs) return { ok: false, errors: [{ index: CARD_LIMITS.legs, error: 'TOO_MANY' }] };
  const known = new Set(registrationParticipantIds);
  const airportCodes = new Set(config.travel.airports.map((a) => a.code));
  const legs: TravelLegData[] = [];
  src.forEach((x, index) => {
    if (!isObj(x)) return;
    const direction = x.direction === 'ARRIVAL' || x.direction === 'DEPARTURE' ? x.direction : null;
    if (!direction) return errors.push({ index, error: 'DIRECTION' });
    const mode = typeof x.mode === 'string' && (TRAVEL_MODES as string[]).includes(x.mode) ? (x.mode as TravelMode) : null;
    if (!mode) return errors.push({ index, error: 'MODE' });
    if (!isLocalTime(x.localTime)) return errors.push({ index, error: 'TIME' });
    let airport: string | null = null;
    let flightNo: string | null = null;
    if (mode === 'PLANE') {
      const a = typeof x.airport === 'string' ? x.airport.trim().toUpperCase() : '';
      if (a === 'OTHER' || airportCodes.has(a) || IATA_RE.test(a)) airport = a;
      else return errors.push({ index, error: 'AIRPORT' });
      if (x.flightNo) {
        flightNo = normalizeFlightNo(x.flightNo);
        if (!flightNo) return errors.push({ index, error: 'FLIGHT_NO' });
      }
    }
    let ids: string[] = [];
    if (Array.isArray(x.participantIds)) {
      ids = [...new Set(x.participantIds.filter((v): v is string => typeof v === 'string'))];
      if (ids.some((id) => !known.has(id)) || (x.participantIds.length > 0 && ids.length === 0)) {
        return errors.push({ index, error: 'PARTICIPANTS' });
      }
      if (ids.length === known.size) ids = [];
    }
    const helpAllowed = config.travel.transportHelp.enabled;
    const wants = helpAllowed && (x.transportHelp === 'REQUESTED' || x.transportHelp === 'HANDLED');
    const people = ids.length || known.size;
    let transportPersons: number | null = null;
    if (wants) {
      const n = x.transportPersons === undefined || x.transportPersons === null || x.transportPersons === '' ? people : Math.floor(Number(x.transportPersons));
      if (!Number.isFinite(n) || n < 1 || n > 30) return errors.push({ index, error: 'PERSONS' });
      transportPersons = n;
    }
    legs.push({
      ...(typeof x.id === 'string' && x.id ? { id: x.id } : {}),
      direction,
      mode,
      airport,
      carrier: cleanLine(x.carrier, CARD_LIMITS.carrier) || null,
      flightNo,
      fromPlace: cleanLine(x.fromPlace, CARD_LIMITS.place) || null,
      localTime: x.localTime as string,
      participantIds: ids,
      transportHelp: wants ? 'REQUESTED' : 'NONE',
      transportPersons,
      transportNeeds: wants ? cleanNeeds(x.transportNeeds) : null,
      note: cleanMultiline(x.note, CARD_LIMITS.note) || null,
    });
  });
  if (errors.length) return { ok: false, errors };
  legs.sort((a, b) => (a.direction === b.direction ? a.localTime.localeCompare(b.localTime) : a.direction === 'ARRIVAL' ? -1 : 1));
  return { ok: true, legs };
}

/** Czy zmiana odcinka unieważnia „załatwiony” transport (inny czas, lot, lotnisko, kierunek albo skład). */
export function legLogisticsChanged(prev: Partial<TravelLegData>, next: TravelLegData): boolean {
  const ids = (v: string[] | undefined) => [...(v ?? [])].sort().join(',');
  return (
    prev.direction !== next.direction ||
    prev.mode !== next.mode ||
    (prev.airport ?? null) !== next.airport ||
    (prev.flightNo ?? null) !== next.flightNo ||
    prev.localTime !== next.localTime ||
    ids(prev.participantIds) !== ids(next.participantIds) ||
    (prev.transportPersons ?? null) !== next.transportPersons
  );
}

/**
 * Stan prośby o transport po zapisie gościa: gość nie może sam ustawić HANDLED ani go „odebrać” adminowi,
 * ale zmiana logistyki odcinka cofa HANDLED na REQUESTED (admin musi sprawdzić transport ponownie).
 */
export function mergeLegForGuest(prev: Partial<TravelLegData> & { transportHelp?: TransportHelp } | null, next: TravelLegData): TransportHelp {
  if (next.transportHelp === 'NONE') return 'NONE';
  if (prev?.transportHelp === 'HANDLED' && !legLogisticsChanged(prev, next)) return 'HANDLED';
  return 'REQUESTED';
}

/** Osoby objęte odcinkiem (pusta lista = wszyscy). */
export function legCovers(leg: Pick<TravelLegData, 'participantIds'>, participantId: string): boolean {
  return leg.participantIds.length === 0 || leg.participantIds.includes(participantId);
}

// ── kompletność ─────────────────────────────────────────────────────────────────────────────

export type CardMissingKey = 'arrival' | 'departure' | 'citizenship' | 'passport';

export interface CardParticipantState {
  id: string;
  firstName?: string | null;
  type?: string | null;
  citizenship?: string | null;
  passportRequested?: boolean | null;
  hasPassport?: boolean;
  dietary?: string | null;
  dietStatus?: string | null;
}

export interface CardRegistrationState {
  status: string;
  participants: CardParticipantState[];
  legs: Array<Pick<TravelLegData, 'direction' | 'participantIds' | 'transportHelp'>>;
}

export interface CardCompleteness {
  done: number;
  total: number;
  missing: Array<{ key: CardMissingKey; participantId?: string }>;
  complete: boolean;
}

/**
 * Kompletność karty z punktu widzenia GOŚCIA (to, co gość ma uzupełnić). Akceptacja diet to zadanie admina —
 * nie wchodzi tutaj (patrz `cardAdminFlags`). Anulowane: nic. Lista rezerwowa: bez podróży (nie kupuje biletów).
 * Wpis per osoba: przyjazd, wyjazd (wg `travel.required`), obywatelstwo (gdy sekcja paszportu włączona),
 * paszport (gdy osoba go potrzebuje i sekcja jest wymagana).
 */
export function cardCompleteness(config: CardConfig | null | undefined, reg: CardRegistrationState): CardCompleteness {
  const missing: CardCompleteness['missing'] = [];
  let total = 0;
  const st = String(reg.status ?? '').toUpperCase();
  if (!config || st === 'CANCELLED') return { done: 0, total: 0, missing, complete: true };
  const travelOn = config.travel.enabled && st !== 'WAITLIST';
  for (const p of reg.participants ?? []) {
    if (travelOn && (config.travel.required === 'arrival' || config.travel.required === 'both')) {
      total++;
      if (!reg.legs.some((l) => l.direction === 'ARRIVAL' && legCovers(l, p.id))) missing.push({ key: 'arrival', participantId: p.id });
    }
    if (travelOn && config.travel.required === 'both') {
      total++;
      if (!reg.legs.some((l) => l.direction === 'DEPARTURE' && legCovers(l, p.id))) missing.push({ key: 'departure', participantId: p.id });
    }
    if (config.documents.enabled) {
      total++;
      const known = !!cleanIso2(p.citizenship) || p.passportRequested === true || p.passportRequested === false;
      if (!known) missing.push({ key: 'citizenship', participantId: p.id });
      if (config.documents.required && needsPassport(p, config)) {
        total++;
        if (!p.hasPassport) missing.push({ key: 'passport', participantId: p.id });
      }
    }
  }
  return { done: total - missing.length, total, missing, complete: missing.length === 0 };
}

export interface CardAdminFlags {
  dietPending: number;
  dietNeedsContact: number;
  transportRequested: number;
  incomplete: boolean;
}

/** Flagi dla panelu (zadania organizatora). */
export function cardAdminFlags(config: CardConfig | null | undefined, reg: CardRegistrationState): CardAdminFlags {
  let dietPending = 0;
  let dietNeedsContact = 0;
  for (const p of reg.participants ?? []) {
    if (!dietKey(p.dietary)) continue;
    const s = cleanDietStatus(p.dietStatus);
    if (config?.diets.review && (s === 'PENDING' || s === null)) dietPending++;
    if (s === 'NEEDS_CONTACT') dietNeedsContact++;
  }
  const transportRequested = (reg.legs ?? []).filter((l) => l.transportHelp === 'REQUESTED').length;
  return { dietPending, dietNeedsContact, transportRequested, incomplete: !cardCompleteness(config, reg).complete };
}

// ── zestawienie przyjazdów (panel, D8) ──────────────────────────────────────────────────────

export interface ArrivalRow {
  registrationId: string;
  registrant: string;
  direction: TravelDirection;
  date: string;
  time: string;
  mode: TravelMode;
  airport: string | null;
  flightNo: string | null;
  persons: number;
  names: string;
  transportHelp: TransportHelp;
  transportPersons: number | null;
  transportNeeds: TransportNeeds | null;
  phone: string;
}

/**
 * Wiersze osi czasu przyjazdów i wyjazdów: posortowane po dniu, godzinie i lotnisku, tylko aktywne zgłoszenia
 * (bez anulowanych i listy rezerwowej). Imiona osób objętych odcinkiem.
 */
export function arrivalRows(
  regs: Array<{
    id: string;
    status: string;
    contact?: { firstName?: string | null; lastName?: string | null; phone?: string | null } | null;
    participants: Array<{ id: string; firstName?: string | null; lastName?: string | null }>;
    legs: TravelLegData[];
  }>,
): ArrivalRow[] {
  const rows: ArrivalRow[] = [];
  for (const r of regs ?? []) {
    const st = String(r.status ?? '').toUpperCase();
    if (st === 'CANCELLED' || st === 'WAITLIST') continue;
    const c = r.contact ?? {};
    for (const l of r.legs ?? []) {
      const ppl = r.participants.filter((p) => legCovers(l, p.id));
      rows.push({
        registrationId: r.id,
        registrant: `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim(),
        direction: l.direction,
        date: l.localTime.slice(0, 10),
        time: l.localTime.slice(11, 16),
        mode: l.mode,
        airport: l.airport,
        flightNo: l.flightNo,
        persons: ppl.length,
        names: ppl.map((p) => `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim()).join(', '),
        transportHelp: l.transportHelp,
        transportPersons: l.transportPersons,
        transportNeeds: l.transportNeeds,
        phone: String(c.phone ?? ''),
      });
    }
  }
  rows.sort(
    (a, b) =>
      a.direction.localeCompare(b.direction) ||
      a.date.localeCompare(b.date) ||
      a.time.localeCompare(b.time) ||
      String(a.airport ?? '').localeCompare(String(b.airport ?? '')) ||
      a.registrant.localeCompare(b.registrant, 'pl'),
  );
  return rows;
}

export const ARRIVALS_CSV_HEADER = [
  'Kierunek', 'Data', 'Godzina', 'Środek', 'Lotnisko', 'Lot', 'Osób', 'Osoby', 'Prośba o transport', 'Osób do transportu',
  'Foteliki', 'Podstawki', 'Duży bagaż', 'Wózek', 'Zgłaszający', 'Telefon', 'Nr zgłoszenia',
] as const;

const MODE_PL: Record<TravelMode, string> = { PLANE: 'samolot', TRAIN: 'pociąg', BUS: 'autokar', CAR: 'samochód', OTHER: 'inne' };
const HELP_PL: Record<TransportHelp, string> = { NONE: '', REQUESTED: 'zgłoszona', HANDLED: 'załatwiona' };

/** Wiersze CSV (pierwszy = nagłówek). `onlyTransport` → tylko odcinki z prośbą o transport. */
export function arrivalsCsvRows(rows: ArrivalRow[], onlyTransport = false): string[][] {
  return [
    [...ARRIVALS_CSV_HEADER],
    ...rows
      .filter((r) => !onlyTransport || r.transportHelp !== 'NONE')
      .map((r) => [
        r.direction === 'ARRIVAL' ? 'przyjazd' : 'wyjazd',
        r.date,
        r.time,
        MODE_PL[r.mode],
        r.airport ?? '',
        r.flightNo ?? '',
        String(r.persons),
        r.names,
        HELP_PL[r.transportHelp],
        r.transportPersons != null ? String(r.transportPersons) : '',
        r.transportNeeds?.childSeats ? String(r.transportNeeds.childSeats) : '',
        r.transportNeeds?.boosters ? String(r.transportNeeds.boosters) : '',
        r.transportNeeds?.bigLuggage ? String(r.transportNeeds.bigLuggage) : '',
        r.transportNeeds?.wheelchair ? 'tak' : '',
        r.registrant,
        r.phone,
        r.registrationId,
      ]),
  ];
}

/**
 * Link do serwisu partnerskiego z parametrami odcinka (jeśli partner je przyjmuje, dopisuje je do adresu
 * w miejscach {airport}, {date}, {time}, {persons}). Bez danych osobowych w adresie.
 */
export function partnerLinkFor(partnerUrl: string | null | undefined, leg: Pick<TravelLegData, 'airport' | 'localTime' | 'transportPersons'>): string | null {
  if (!isSafePartnerUrl(partnerUrl)) return null;
  const rep: Record<string, string> = {
    airport: leg.airport && leg.airport !== 'OTHER' ? leg.airport : '',
    date: leg.localTime.slice(0, 10),
    time: leg.localTime.slice(11, 16),
    persons: leg.transportPersons != null ? String(leg.transportPersons) : '',
  };
  return partnerUrl!.trim().replace(/\{(airport|date|time|persons)\}/g, (_, k: string) => encodeURIComponent(rep[k]));
}
