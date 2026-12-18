/**
 * „Deklaracje udziału” — opcjonalne pola wyboru przy uczestniku zgłoszenia, np. „Chcę wziąć udział
 * w akcji ewangelizacyjnej po rekolekcjach”. Niezobowiązująca deklaracja zainteresowania wydarzeniem
 * towarzyszącym: NIE wpływa na cenę, limity miejsc, pokoje ani harmonogram wpłat.
 *
 * - Konfiguracja per event: lista 0..n deklaracji (tabela `EventDeclarations`, poza `pricingConfig`).
 * - Zapis per UCZESTNIK: `Participant.declarations` = { [id deklaracji]: { on, at, by } }.
 * - PRYWATNOŚĆ: deklaracja może ujawniać przekonania religijne — nie wolno jej wysyłać do analityki,
 *   pokazywać publicznie ani umieszczać w adresach. Publicznie wychodzi wyłącznie konfiguracja (etykiety).
 *
 * Plik bez importów wykonywalnych (lustro w `api/src/_shared/`).
 */

export const DECLARATION_LANGS = ['pl', 'en', 'it', 'ko', 'zh'] as const;
export type DeclarationLang = (typeof DECLARATION_LANGS)[number];
export type DeclarationText = Partial<Record<DeclarationLang, string>>;

export interface DeclarationDef {
  /** stały identyfikator (małe litery, cyfry, „-”, „_”) — klucz w `Participant.declarations` */
  id: string;
  enabled: boolean;
  /** etykieta pola wyboru */
  label: DeclarationText;
  /** krótki opis pod polem */
  description?: DeclarationText;
  /** ostatni dzień (RRRR-MM-DD, czas polski, włącznie), w którym gość może sam zmienić deklarację; brak = bez terminu */
  changeUntil?: string;
}

export interface DeclarationsConfig {
  version: 1;
  items: DeclarationDef[];
}

export type DeclarationSource = 'guest' | 'admin';

/** Jeden wpis przy uczestniku: stan, chwila ostatniej zmiany (ISO) i kto zmienił. */
export interface DeclarationMark {
  on: boolean;
  at: string;
  by: DeclarationSource;
}
export type ParticipantDeclarations = Record<string, DeclarationMark>;

export const DECLARATION_LIMITS = { items: 5, label: 200, description: 600 } as const;

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function cleanText(v: unknown, max: number): DeclarationText {
  const out: DeclarationText = {};
  if (typeof v === 'string') {
    const s = v.trim().slice(0, max);
    if (s) out.pl = s;
    return out;
  }
  if (!isObj(v)) return out;
  for (const l of DECLARATION_LANGS) {
    const raw = v[l];
    if (typeof raw !== 'string') continue;
    const s = raw.replace(/\s+/g, ' ').trim().slice(0, max);
    if (s) out[l] = s;
  }
  return out;
}

/** Czy to prawdziwa data kalendarzowa w zapisie RRRR-MM-DD. */
export function isDeclarationDate(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  const m = DATE_RE.exec(v);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

export function emptyDeclarationsConfig(): DeclarationsConfig {
  return { version: 1, items: [] };
}

/**
 * Porządkuje konfigurację z panelu / bazy: znane pola, 5 języków, limity, poprawne i niepowtarzalne
 * identyfikatory. Deklaracja bez żadnej etykiety nie może być włączona. Uwagi (po polsku) w `problems`.
 */
export function normalizeDeclarationsConfig(raw: unknown): { config: DeclarationsConfig; problems: string[] } {
  const problems: string[] = [];
  const src = isObj(raw) && Array.isArray(raw.items) ? raw.items : Array.isArray(raw) ? raw : [];
  const items: DeclarationDef[] = [];
  const used = new Set<string>();
  const freeId = () => {
    for (let i = 1; ; i++) {
      const id = `deklaracja-${i}`;
      if (!used.has(id)) return id;
    }
  };
  for (const it of src) {
    if (!isObj(it)) continue;
    if (items.length >= DECLARATION_LIMITS.items) {
      problems.push(`Za dużo deklaracji — zapisano pierwsze ${DECLARATION_LIMITS.items}.`);
      break;
    }
    let id = typeof it.id === 'string' ? it.id.trim().toLowerCase() : '';
    if (!ID_RE.test(id) || used.has(id)) {
      const fresh = freeId();
      if (id) problems.push(`Identyfikator „${id}” jest niepoprawny albo się powtarza — zmieniono na „${fresh}”.`);
      id = fresh;
    }
    used.add(id);
    const label = cleanText(it.label, DECLARATION_LIMITS.label);
    const description = cleanText(it.description, DECLARATION_LIMITS.description);
    let enabled = it.enabled === true;
    if (enabled && Object.keys(label).length === 0) {
      enabled = false;
      problems.push(`Deklaracja „${id}” nie ma etykiety — została wyłączona.`);
    }
    const def: DeclarationDef = { id, enabled, label };
    if (Object.keys(description).length) def.description = description;
    if (it.changeUntil !== undefined && it.changeUntil !== null && it.changeUntil !== '') {
      if (isDeclarationDate(it.changeUntil)) def.changeUntil = it.changeUntil;
      else problems.push(`Deklaracja „${id}”: termin zmian ma niepoprawną datę — pominięto (brak terminu).`);
    }
    items.push(def);
  }
  return { config: { version: 1, items }, problems };
}

/** Wersja publiczna (lejek, strona gościa): tylko WŁĄCZONE deklaracje z etykietą. Żadnych danych osób. */
export function publicDeclarations(config: DeclarationsConfig | null | undefined): DeclarationDef[] {
  return normalizeDeclarationsConfig(config ?? null).config.items
    .filter((d) => d.enabled && Object.keys(d.label).length > 0)
    .map((d) => ({ ...d }));
}

/** Tekst w języku gościa; zapas: język → EN → PL → pierwszy niepusty. */
export function pickDeclarationText(t: DeclarationText | string | null | undefined, lang: string | null | undefined): string {
  if (typeof t === 'string') return t;
  if (!t) return '';
  const l = String(lang ?? '').slice(0, 2).toLowerCase() as DeclarationLang;
  const direct = t[l];
  if (direct && direct.trim()) return direct;
  if (t.en && t.en.trim()) return t.en;
  if (t.pl && t.pl.trim()) return t.pl;
  for (const k of DECLARATION_LANGS) {
    const v = t[k];
    if (v && v.trim()) return v;
  }
  return '';
}

/** Dzisiejsza data w czasie polskim (RRRR-MM-DD). */
export function declarationToday(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Czy termin samodzielnych zmian jeszcze trwa (`changeUntil` włącznie; brak terminu = zawsze). */
export function declarationOpenForGuest(def: Pick<DeclarationDef, 'changeUntil'>, today: string = declarationToday()): boolean {
  return !def.changeUntil || today <= def.changeUntil;
}

export type DeclarationLock = 'DISABLED' | 'CANCELLED' | 'DEADLINE';

/**
 * Dlaczego GOŚĆ nie może sam zmienić deklaracji (null = może). Opłacenie zgłoszenia niczego nie blokuje.
 * Admin nie jest tym ograniczany.
 */
export function declarationGuestLock(
  def: Pick<DeclarationDef, 'enabled' | 'changeUntil'> | null | undefined,
  registrationStatus: string | null | undefined,
  today: string = declarationToday(),
): DeclarationLock | null {
  if (!def || def.enabled !== true) return 'DISABLED';
  if (String(registrationStatus ?? '').toUpperCase() === 'CANCELLED') return 'CANCELLED';
  if (!declarationOpenForGuest(def, today)) return 'DEADLINE';
  return null;
}

/** Wybór przysłany przez klienta: tylko znane identyfikatory i wartości logiczne (`true` / `false`). */
export function cleanDeclarationChoice(raw: unknown, defs: Array<Pick<DeclarationDef, 'id'>>): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  if (!isObj(raw)) return out;
  for (const d of defs) {
    const v = raw[d.id];
    if (v === true || v === false) out[d.id] = v;
  }
  return out;
}

/** Zapis z bazy → poprawne wpisy (odporne na śmieci w JSON). */
export function readDeclarations(raw: unknown): ParticipantDeclarations {
  const out: ParticipantDeclarations = {};
  if (!isObj(raw)) return out;
  for (const [id, v] of Object.entries(raw)) {
    if (!ID_RE.test(id) || !isObj(v) || typeof v.on !== 'boolean') continue;
    out[id] = { on: v.on, at: typeof v.at === 'string' ? v.at : '', by: v.by === 'admin' ? 'admin' : 'guest' };
  }
  return out;
}

export function isDeclared(raw: unknown, id: string): boolean {
  return readDeclarations(raw)[id]?.on === true;
}

/**
 * Nakłada wybór na dotychczasowe wpisy. Znacznik czasu i źródło zmieniają się TYLKO, gdy zmienia się stan
 * (brak wpisu + „nie” = nadal brak wpisu). Zwraca nowe wpisy (`null`, gdy nie ma żadnego) i listę zmienionych id.
 */
export function applyDeclarationChoice(
  prev: unknown,
  choice: Record<string, boolean>,
  by: DeclarationSource,
  nowIso: string,
): { next: ParticipantDeclarations | null; changed: string[] } {
  const next = readDeclarations(prev);
  const changed: string[] = [];
  for (const [id, on] of Object.entries(choice)) {
    const cur = next[id];
    if ((cur?.on === true) === on) continue;
    next[id] = { on, at: nowIso, by };
    changed.push(id);
  }
  return { next: Object.keys(next).length ? next : null, changed };
}

const nameKey = (p: { firstName?: string | null; lastName?: string | null }) =>
  `${String(p.firstName ?? '').trim()}|${String(p.lastName ?? '').trim()}`.toLowerCase();

/**
 * Edycja zgłoszenia tworzy uczestników od nowa — tu dopasowujemy nowych do dotychczasowych, żeby deklaracje
 * nie zginęły (także gdy klient, np. Personal OS albo stara karta panelu, w ogóle ich nie przysyła).
 * Kolejność: ta sama pozycja i to samo imię + nazwisko → inaczej pierwsza nieużyta osoba o tym samym
 * imieniu i nazwisku → inaczej ta sama pozycja, o ile liczba osób się nie zmieniła (poprawka literówki).
 */
export function matchPreviousDeclarations<T>(
  previous: Array<{ firstName?: string | null; lastName?: string | null; declarations?: T }>,
  next: Array<{ firstName?: string | null; lastName?: string | null }>,
): Array<T | null> {
  const used = new Set<number>();
  const out: Array<T | null> = next.map(() => null);
  const taken = next.map(() => false);
  next.forEach((p, i) => {
    if (previous[i] && nameKey(previous[i]) === nameKey(p)) {
      out[i] = previous[i].declarations ?? null;
      used.add(i);
      taken[i] = true;
    }
  });
  next.forEach((p, i) => {
    if (taken[i]) return;
    const j = previous.findIndex((q, k) => !used.has(k) && nameKey(q) === nameKey(p));
    if (j >= 0) {
      out[i] = previous[j].declarations ?? null;
      used.add(j);
      taken[i] = true;
    }
  });
  if (previous.length === next.length) {
    next.forEach((_, i) => {
      if (taken[i] || used.has(i)) return;
      out[i] = previous[i].declarations ?? null;
      used.add(i);
    });
  }
  return out;
}

// ── Zestawienie chętnych (panel) ────────────────────────────────────────────────────────────

export interface DeclarationSummaryRegistration {
  id?: string;
  status: string;
  locale?: string | null;
  contact?: { firstName?: string | null; lastName?: string | null; email?: string | null; phone?: string | null; countryCode?: string | null } | null;
  participants: Array<{
    type?: string | null;
    firstName?: string | null;
    lastName?: string | null;
    age?: number | null;
    declarations?: unknown;
  }>;
}

export interface DeclarationSummaryPerson {
  registrationId: string;
  firstName: string;
  lastName: string;
  /** wiek tylko dla dzieci */
  age: number | null;
  child: boolean;
  countryCode: string;
  registrant: string;
  email: string;
  phone: string;
  locale: string;
  /** chwila ostatniej zmiany deklaracji (ISO) i kto zmienił */
  at: string;
  by: DeclarationSource;
}

export interface DeclarationSummaryItem {
  id: string;
  label: string;
  enabled: boolean;
  changeUntil: string | null;
  /** liczba OSÓB z deklaracją „tak” w aktywnych zgłoszeniach */
  count: number;
  /** liczba zgłoszeń, w których ktoś zadeklarował udział */
  registrations: number;
  people: DeclarationSummaryPerson[];
}

const activeStatus = (s: string | null | undefined) => {
  const u = String(s ?? '').toUpperCase();
  return u !== 'CANCELLED' && u !== 'WAITLIST';
};

/**
 * Lista chętnych per deklaracja. Liczy OSOBY w aktywnych zgłoszeniach (bez anulowanych i listy rezerwowej —
 * jak licznik miejsc i zestawienie diet). Etykiety po polsku (panel).
 */
export function summarizeDeclarations(
  config: DeclarationsConfig | null | undefined,
  regs: DeclarationSummaryRegistration[],
  lang = 'pl',
): DeclarationSummaryItem[] {
  const items = normalizeDeclarationsConfig(config ?? null).config.items;
  return items.map((def) => {
    const people: DeclarationSummaryPerson[] = [];
    let registrations = 0;
    for (const reg of regs ?? []) {
      if (!reg || !activeStatus(reg.status)) continue;
      const c = reg.contact ?? {};
      const registrant = `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim();
      let any = false;
      for (const p of reg.participants ?? []) {
        const mark = readDeclarations(p.declarations)[def.id];
        if (!mark?.on) continue;
        any = true;
        const child = String(p.type ?? '').toLowerCase() === 'child';
        people.push({
          registrationId: String(reg.id ?? ''),
          firstName: String(p.firstName ?? '').trim(),
          lastName: String(p.lastName ?? '').trim(),
          age: child && p.age != null ? Number(p.age) : null,
          child,
          countryCode: String(c.countryCode ?? '').toUpperCase(),
          registrant,
          email: String(c.email ?? ''),
          phone: String(c.phone ?? ''),
          locale: String(reg.locale ?? ''),
          at: mark.at,
          by: mark.by,
        });
      }
      if (any) registrations++;
    }
    people.sort((a, b) => a.lastName.localeCompare(b.lastName, 'pl') || a.firstName.localeCompare(b.firstName, 'pl'));
    return {
      id: def.id,
      label: pickDeclarationText(def.label, lang) || def.id,
      enabled: def.enabled,
      changeUntil: def.changeUntil ?? null,
      count: people.length,
      registrations,
      people,
    };
  });
}

export const DECLARATION_CSV_HEADER = ['Imię', 'Nazwisko', 'Dziecko (wiek)', 'Kraj', 'Zgłaszający', 'E-mail zgłaszającego', 'Telefon zgłaszającego', 'Język', 'Zmieniono', 'Kto zmienił', 'Nr zgłoszenia'] as const;

/** Wiersze pliku CSV z listą chętnych (pierwszy wiersz = nagłówek). */
export function declarationCsvRows(item: DeclarationSummaryItem): string[][] {
  return [
    [...DECLARATION_CSV_HEADER],
    ...item.people.map((p) => [
      p.firstName,
      p.lastName,
      p.child ? (p.age != null ? String(p.age) : 'tak') : '',
      p.countryCode,
      p.registrant,
      p.email,
      p.phone,
      p.locale,
      p.at,
      p.by === 'admin' ? 'administrator' : 'gość',
      p.registrationId,
    ]),
  ];
}

/** Tekst do kolumny eksportu zgłoszeń: „Etykieta: Jan Kowalski, Anna Kowalska” (deklaracje rozdzielone „ | ”). */
export function declarationExportText(
  config: DeclarationsConfig | null | undefined,
  participants: Array<{ firstName?: string | null; lastName?: string | null; declarations?: unknown }>,
  lang = 'pl',
): string {
  return declaredLines(normalizeDeclarationsConfig(config ?? null).config.items, participants, lang)
    .map((l) => `${l.label}: ${l.names.join(', ')}`)
    .join(' | ');
}

/** Kto zadeklarował udział — per deklaracja, tylko te, w których jest choć jedna osoba (mail, szczegóły zgłoszenia). */
export function declaredLines(
  defs: DeclarationDef[],
  participants: Array<{ firstName?: string | null; lastName?: string | null; declarations?: unknown }>,
  lang: string | null | undefined,
): Array<{ id: string; label: string; names: string[] }> {
  const out: Array<{ id: string; label: string; names: string[] }> = [];
  for (const def of defs ?? []) {
    const names = (participants ?? [])
      .filter((p) => isDeclared(p.declarations, def.id))
      .map((p) => `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim())
      .filter(Boolean);
    if (names.length) out.push({ id: def.id, label: pickDeclarationText(def.label, lang) || def.id, names });
  }
  return out;
}

// ── Gotowa treść: ewangelizacja po United In Mission (27–29.08.2027) ─────────────────────────

export const UIM_OUTREACH_PRESET: DeclarationDef = {
  id: 'ewangelizacja',
  enabled: true,
  label: {
    pl: 'Chcę wziąć udział w akcji ewangelizacyjnej po rekolekcjach (27–29.08)',
    en: 'I would like to take part in the evangelisation outreach after the retreat (27–29 August)',
    it: 'Desidero partecipare alla missione di evangelizzazione dopo il ritiro (27–29 agosto)',
    ko: '피정 후 복음화 활동(8월 27–29일)에 참여하고 싶습니다',
    zh: '我愿意参加避静之后的福传活动（8月27–29日）',
  },
  description: {
    pl: '27–29 sierpnia 2027 (piątek–niedziela), Łódź, Kraków lub inne miejsce w Polsce. Szczegóły podamy wkrótce. Deklaracja jest niezobowiązująca i możesz ją zmienić.',
    en: '27–29 August 2027 (Friday to Sunday), in Łódź, Kraków or another place in Poland. Details will follow soon. This is a non-binding expression of interest and you can change it later.',
    it: "27–29 agosto 2027 (da venerdì a domenica), a Łódź, a Cracovia o in un'altra località della Polonia. I dettagli saranno comunicati a breve. L'adesione non è vincolante e potrai modificarla.",
    ko: '2027년 8월 27–29일(금–일), 우치(Łódź), 크라쿠프 또는 폴란드의 다른 곳. 자세한 내용은 곧 안내해 드립니다. 이 신청은 의무가 아니며 나중에 변경할 수 있습니다.',
    zh: '2027年8月27–29日（周五至主日），罗兹（Łódź）、克拉科夫或波兰其他地方。详情稍后公布。此意向不具约束力，之后可以更改。',
  },
};
