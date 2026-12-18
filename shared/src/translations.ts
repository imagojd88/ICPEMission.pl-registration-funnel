/**
 * „Zgłoś poprawki tłumaczenia” — czysta logika wspólna dla API, strony tłumacza i panelu
 * (bez importów wykonywalnych; lustro: api/src/_shared/translations.ts).
 *
 * Katalog fraz systemowych buduje `deploy/translation-catalog.cjs` z plików repo (locale, maile, słowniki shared).
 * Poprawki tłumaczy są PROPOZYCJAMI — na żywo wchodzą dopiero po zmianie plików repo
 * (`deploy/apply-translation-fixes.mjs`) i wdrożeniu.
 */

export const TR_LANGS = ['pl', 'en', 'it', 'ko', 'zh'] as const;
export type TrLang = (typeof TR_LANGS)[number];

export const TR_LANG_NAMES: Record<TrLang, { pl: string; en: string; native: string; code: string }> = {
  pl: { pl: 'polski', en: 'Polish', native: 'polski', code: 'PL' },
  en: { pl: 'angielski', en: 'English', native: 'English', code: 'EN' },
  it: { pl: 'włoski', en: 'Italian', native: 'italiano', code: 'IT' },
  ko: { pl: 'koreański', en: 'Korean', native: '한국어', code: 'KO' },
  zh: { pl: 'chiński', en: 'Chinese', native: '中文', code: 'ZH' },
};

/** Limity długości (znaki) — propozycje to niezaufany tekst. */
export const TR_MAX_TEXT = 2000;
export const TR_MAX_COMMENT = 1000;
export const TR_MAX_NOTE = 4000;
export const TR_MAX_NAME = 80;
/** Ile dni działa klucz odczytu eksportu tury. */
export const TR_READ_KEY_DAYS = 14;

/** szkic · zgłoszona · wdrożona · odrzucona · nieaktualna */
export type TrProposalStatus = 'DRAFT' | 'SUBMITTED' | 'DEPLOYED' | 'REJECTED' | 'STALE';
/** czeka na wdrożenie · wdrożona */
export type TrRoundStatus = 'WAITING' | 'DEPLOYED';

export const TR_STATUS_PL: Record<TrProposalStatus, string> = {
  DRAFT: 'szkic', SUBMITTED: 'zgłoszona', DEPLOYED: 'wdrożona', REJECTED: 'odrzucona', STALE: 'nieaktualna',
};
export const TR_STATUS_EN: Record<TrProposalStatus, string> = {
  DRAFT: 'draft', SUBMITTED: 'submitted', DEPLOYED: 'live', REJECTED: 'declined', STALE: 'outdated',
};

export interface TrCatalogItem {
  id: string;
  kind: 'locale' | 'mail' | 'shared';
  group: string;
  /** klucz pliku locale (dla `locale:*`) */
  key?: string;
  /** plik źródłowy i wiersz (dla `mail:*` / `shared:*`) */
  file?: string;
  line?: number;
  /** gdzie w pliku: funkcja › właściwość */
  hint?: string;
  values: Partial<Record<TrLang, string>>;
  /** języki, w których ta pozycja jest ekranem obsługi (poza zakresem, domyślnie ukryta) */
  staff?: string[];
  /** powód, dla którego pozycji nie da się poprawiać z formularza (np. lista) */
  readonly?: string;
  /** ile razy ten sam tekst występuje w pliku źródłowym */
  occ?: number;
}
export interface TrCatalogGroup { pl: string; en: string; order: number; known?: boolean }
export interface TrCatalog {
  version: number;
  hash: string;
  langs: string[];
  groups: Record<string, TrCatalogGroup>;
  items: TrCatalogItem[];
  unparsed: Array<{ file: string; line: number; where: string; hint: string; reason: string }>;
  attention: Partial<Record<TrLang, Array<{ id: string; note: string }>>>;
  stats: { total: number; locale: number; mail: number; shared: number; unparsed: number };
}

export const isTrLang = (v: unknown): v is TrLang => typeof v === 'string' && (TR_LANGS as readonly string[]).includes(v);
/** Klucz zaproszenia / klucz odczytu: 32 znaki base64url. */
export const isTrKeyFormat = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{32}$/.test(v);
export const isTrPhraseId = (v: unknown): v is string => typeof v === 'string' && v.length <= 200 && /^(locale|mail|shared):[A-Za-z0-9_.:$-]+$/.test(v);

// ── zmienne ──────────────────────────────────────────────────────────────────────────────────

/** Koniec bloku `{…}` zaczynającego się w `i` (indeks za `}`); napisy w środku są pomijane. */
function endOfBraces(s: string, i: number): number {
  let depth = 0;
  let j = i;
  let quote = '';
  while (j < s.length) {
    const c = s[j];
    if (quote) {
      if (c === '\\') { j += 2; continue; }
      if (c === quote) quote = '';
      else if (quote === '`' && c === '$' && s[j + 1] === '{') { j = endOfBraces(s, j + 1); continue; }
      j += 1;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') quote = c;
    else if (c === '{') depth += 1;
    else if (c === '}') { depth -= 1; if (depth === 0) return j + 1; }
    j += 1;
  }
  return s.length;
}

/**
 * Chronione znaczniki w tekście: `{{zmienna}}` (pliki locale) i `${wyrażenie}` (maile, słowniki w kodzie).
 * Zwraca posortowaną listę bez powtórzeń; odstępy w `{{ x }}` nie mają znaczenia.
 */
export function trVars(text: unknown): string[] {
  const s = String(text ?? '');
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === '$' && s[i + 1] === '{') {
      const e = endOfBraces(s, i + 1);
      out.push(s.slice(i, e).replace(/\s+/g, ' '));
      i = e;
      continue;
    }
    if (s[i] === '{' && s[i + 1] === '{') {
      const e = s.indexOf('}}', i + 2);
      if (e > 0) { out.push(`{{${s.slice(i + 2, e).trim()}}}`); i = e + 2; continue; }
    }
    i += 1;
  }
  return [...new Set(out)].sort();
}
export const trSameVars = (a: unknown, b: unknown): boolean => JSON.stringify(trVars(a)) === JSON.stringify(trVars(b));

/** Bieżąca wartość frazy w języku ('' gdy brak). */
export const trCurrent = (item: TrCatalogItem | null | undefined, lang: string): string =>
  (item && typeof item.values[lang as TrLang] === 'string' ? (item.values[lang as TrLang] as string) : '');

/**
 * Wzorce, z którymi musi się zgadzać zestaw zmiennych propozycji:
 *  - `locale:*` — wzorzec EN, a także obecne tłumaczenie (ono już działa na stronie),
 *  - `mail:*` / `shared:*` — WYŁĄCZNIE obecny tekst w tym języku: `${…}` to kod, a jego zestaw bywa celowo inny
 *    w każdym języku (np. angielska liczba mnoga `${n === 1 ? 'room' : 'rooms'}`).
 */
export function trVarPatterns(item: TrCatalogItem, lang: string): string[][] {
  const cur = trCurrent(item, lang);
  const pats: string[][] = [];
  if (item.kind === 'locale') {
    if (typeof item.values.en === 'string') pats.push(trVars(item.values.en));
    if (cur || !pats.length) pats.push(trVars(cur));
  } else {
    pats.push(trVars(cur));
  }
  return pats;
}

export type TrValidationCode = 'OK' | 'EMPTY' | 'SAME' | 'TOO_LONG' | 'VARS' | 'READONLY' | 'NO_LANG' | 'CONTROL';
export interface TrValidation { ok: boolean; code: TrValidationCode; missing: string[]; extra: string[]; expected: string[] }

/** Czy pozycję w ogóle można poprawiać w tym języku. */
export function trEditable(item: TrCatalogItem, lang: string): TrValidationCode {
  if (item.readonly) return 'READONLY';
  if (item.kind !== 'locale' && typeof item.values[lang as TrLang] !== 'string') return 'NO_LANG';
  if (item.kind === 'locale' && typeof item.values[lang as TrLang] !== 'string' && typeof item.values.en !== 'string') return 'NO_LANG';
  return 'OK';
}

/** Sprawdza propozycję (niepustą). Zestaw zmiennych musi być identyczny z jednym z wzorców. */
export function trValidateProposal(item: TrCatalogItem, lang: string, proposal: unknown): TrValidation {
  const text = typeof proposal === 'string' ? proposal : '';
  const base: TrValidation = { ok: false, code: 'OK', missing: [], extra: [], expected: [] };
  const ed = trEditable(item, lang);
  if (ed !== 'OK') return { ...base, code: ed };
  if (!text.trim()) return { ...base, code: 'EMPTY' };
  if (text.length > TR_MAX_TEXT) return { ...base, code: 'TOO_LONG' };
  // znaki sterujące (poza nowym wierszem i tabulatorem) nie mają czego szukać w tekście interfejsu
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return { ...base, code: 'CONTROL' };
  if (text === trCurrent(item, lang)) return { ...base, code: 'SAME' };
  const got = trVars(text);
  const pats = trVarPatterns(item, lang);
  for (const p of pats) if (JSON.stringify(p) === JSON.stringify(got)) return { ...base, ok: true, expected: p };
  const expected = pats[0] ?? [];
  return {
    ...base, code: 'VARS', expected,
    missing: expected.filter((v) => !got.includes(v)),
    extra: got.filter((v) => !expected.includes(v)),
  };
}

// ── długość tekstu przycisku ─────────────────────────────────────────────────────────────────

/** Szerokość „na oko”: znak CJK / pełnej szerokości = 2, pozostałe = 1; zmienne liczone jak 4 znaki. */
export function trVisualWidth(text: unknown): number {
  const s = String(text ?? '').replace(/\{\{[^}]*\}\}/g, 'xxxx');
  let w = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    w += (c >= 0x1100 && c <= 0x115f) || (c >= 0x2e80 && c <= 0xa4cf) || (c >= 0xac00 && c <= 0xd7a3) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xfe30 && c <= 0xfe4f) || (c >= 0xff00 && c <= 0xff60) || (c >= 0xffe0 && c <= 0xffe6) ? 2 : 1;
  }
  return w;
}
const BUTTON_KEY = /(^|[._])(cta|btn|button|submit|next|back|save|cancel|retry|resume|discard|confirm|copy|close|add|remove|edit|send|pay|register)([._]|$)/i;
const NOT_BUTTON = /(error|hint|title|desc|note|saved|label|placeholder|_ph)$/i;
/** Czy fraza wygląda na tekst przycisku (po nazwie klucza locale). */
export function trIsButton(item: TrCatalogItem): boolean {
  if (item.kind !== 'locale' || !item.key) return false;
  const last = item.key.split('.').slice(1).join('.');
  return BUTTON_KEY.test(last) && !NOT_BUTTON.test(last);
}
/** Ostrzeżenie (nie blokada): tekst przycisku wyraźnie dłuższy od wzorca EN. Zwraca { width, pattern } albo null. */
export function trLengthWarning(item: TrCatalogItem, proposal: unknown): { width: number; pattern: number } | null {
  if (!trIsButton(item) || typeof item.values.en !== 'string') return null;
  const pattern = trVisualWidth(item.values.en);
  const width = trVisualWidth(proposal);
  return width > pattern * 1.4 + 4 ? { width, pattern } : null;
}

// ── różnica „było → będzie” ──────────────────────────────────────────────────────────────────

/** Wspólny początek i koniec + to, co pomiędzy (usuwane / dodawane). Liczone po znakach Unicode. */
export function trDiff(before: unknown, after: unknown): { prefix: string; removed: string; added: string; suffix: string } {
  const a = Array.from(String(before ?? ''));
  const b = Array.from(String(after ?? ''));
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p += 1;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s += 1;
  return {
    prefix: a.slice(0, p).join(''),
    removed: a.slice(p, a.length - s).join(''),
    added: b.slice(p, b.length - s).join(''),
    suffix: a.slice(a.length - s).join(''),
  };
}

// ── statusy ──────────────────────────────────────────────────────────────────────────────────

export interface TrRowLike { base: string; proposal: string; comment?: string; status: string }

/**
 * Status propozycji względem BIEŻĄCEJ wartości frazy w katalogu:
 *  odrzucona zostaje odrzucona; wartość w katalogu = propozycja → wdrożona;
 *  wartość w katalogu ≠ wartość, którą widział tłumacz → nieaktualna; inaczej szkic / zgłoszona.
 * Wiersz bez propozycji (sam komentarz albo „OK, bez zmian”) nigdy nie jest „wdrożony” ani „nieaktualny”.
 */
export function trProposalState(row: TrRowLike, current: string | null | undefined): TrProposalStatus {
  const st = (['DRAFT', 'SUBMITTED', 'DEPLOYED', 'REJECTED', 'STALE'] as const).includes(row.status as TrProposalStatus) ? (row.status as TrProposalStatus) : 'DRAFT';
  if (st === 'REJECTED') return 'REJECTED';
  if (!row.proposal) return st === 'DEPLOYED' || st === 'STALE' ? st : st;
  const cur = current ?? '';
  if (cur === row.proposal) return 'DEPLOYED';
  if (st === 'DEPLOYED') return 'DEPLOYED'; // wdrożona wcześniej, a fraza zmieniła się później — historia zostaje
  if (st === 'STALE') return 'STALE';
  if (cur !== row.base) return 'STALE';
  return st === 'SUBMITTED' ? 'SUBMITTED' : 'DRAFT';
}

/**
 * Tura jest wdrożona, gdy ma co najmniej jedną propozycję tekstu i KAŻDA jest wdrożona, odrzucona albo nieaktualna
 * (zastąpiona), przy czym co najmniej jedna jest wdrożona albo odrzucona. Tura z samymi komentarzami / uwagą ogólną
 * czeka, aż administrator oznaczy ją ręcznie.
 */
export function trRoundState(statuses: readonly string[]): TrRoundStatus {
  if (!statuses.length) return 'WAITING';
  if (statuses.some((s) => s === 'SUBMITTED' || s === 'DRAFT')) return 'WAITING';
  return statuses.some((s) => s === 'DEPLOYED' || s === 'REJECTED') ? 'DEPLOYED' : 'WAITING';
}

/** Konflikt: dwóch (lub więcej) tłumaczy zaproponowało RÓŻNE teksty tej samej frazy w tym samym języku. */
export function trConflicts(rows: ReadonlyArray<{ inviteId: string; phraseId: string; lang: string; proposal: string; status: string }>): Set<string> {
  const by = new Map<string, Map<string, Set<string>>>();
  for (const r of rows) {
    if (!r.proposal || r.status === 'REJECTED' || r.status === 'STALE' || r.status === 'DEPLOYED') continue;
    const k = `${r.lang}|${r.phraseId}`;
    if (!by.has(k)) by.set(k, new Map());
    const m = by.get(k) as Map<string, Set<string>>;
    if (!m.has(r.inviteId)) m.set(r.inviteId, new Set());
    (m.get(r.inviteId) as Set<string>).add(r.proposal);
  }
  const out = new Set<string>();
  for (const [k, m] of by) {
    if (m.size < 2) continue;
    const all = new Set<string>();
    for (const s of m.values()) for (const p of s) all.add(p);
    if (all.size > 1) out.add(k);
  }
  return out;
}
export const trConflictKey = (lang: string, phraseId: string): string => `${lang}|${phraseId}`;

// ── widok tłumacza ───────────────────────────────────────────────────────────────────────────

/** Pozycje pokazywane tłumaczowi języka `lang` (bez tych, których w tym języku nie ma). */
export function trItemsForLang(catalog: Pick<TrCatalog, 'items'>, lang: string): TrCatalogItem[] {
  return catalog.items.filter((it) => trEditable(it, lang) !== 'NO_LANG');
}
export const trIsStaff = (item: TrCatalogItem, lang: string): boolean => Array.isArray(item.staff) && item.staff.includes(lang);

export interface TrProgress { total: number; reviewed: number; fixes: number; comments: number }
/** Postęp: „przejrzano X z Y, poprawek N” (pozycje poza zakresem nie liczą się do Y). */
export function trProgress(
  items: readonly TrCatalogItem[], lang: string,
  rows: ReadonlyArray<{ phraseId: string; proposal: string; comment?: string; reviewed?: boolean; status: string }>,
): TrProgress {
  const inScope = new Set(items.filter((it) => !trIsStaff(it, lang) && !it.readonly).map((it) => it.id));
  const touched = new Set<string>();
  const fixes = new Set<string>();
  const comments = new Set<string>();
  for (const r of rows) {
    if (r.status === 'REJECTED' && !r.reviewed) continue;
    if (r.proposal || r.comment || r.reviewed) touched.add(r.phraseId);
    if (r.proposal && r.status !== 'REJECTED' && r.status !== 'STALE') fixes.add(r.phraseId);
    if (r.comment) comments.add(r.phraseId);
  }
  let reviewed = 0;
  for (const id of touched) if (inScope.has(id)) reviewed += 1;
  return { total: inScope.size, reviewed, fixes: fixes.size, comments: comments.size };
}

// ── eksport i polecenie dla asystenta ────────────────────────────────────────────────────────

export interface TrExportEntry {
  id: string;
  jezyk: string;
  bylo: string;
  /** null = sam komentarz, bez zmiany tekstu */
  ma_byc: string | null;
  komentarz: string;
  autor: string;
  status: string;
  /** inni tłumacze zaproponowali inny tekst tej frazy */
  konflikt?: boolean;
  /** dla pozycji z plików .ts: plik i wiersz w chwili eksportu */
  plik?: string;
  wiersz?: number;
  /** klucz pliku locale */
  klucz?: string;
  /** ile razy tekst występuje w pliku */
  wystapien?: number;
}
export interface TrExport {
  format: 'icpe-translation-fixes';
  wersja: 1;
  tura: { id: string; nr: number; jezyk: string; autor: string; zgloszona: string; status: string };
  katalog: string;
  poprawki: TrExportEntry[];
  uwagi_ogolne: string[];
  pominiete: Array<{ id: string; status: string; powod: string }>;
}

/** Odmiana „poprawka” po polsku. */
export function trPluralPl(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n);
  if (a === 1) return one;
  const d = a % 10;
  const h = a % 100;
  return d >= 2 && d <= 4 && !(h >= 12 && h <= 14) ? few : many;
}
export const trFixesPl = (n: number): string => `${n} ${trPluralPl(n, 'poprawka', 'poprawki', 'poprawek')}`;
export const trNotesPl = (n: number): string => `${n} ${trPluralPl(n, 'uwaga ogólna', 'uwagi ogólne', 'uwag ogólnych')}`;
export const trCommentsPl = (n: number): string => `${n} ${trPluralPl(n, 'komentarz', 'komentarze', 'komentarzy')}`;

/** Gotowy tekst do wklejenia asystentowi (Claude). `exportUrl` puste → wersja z plikiem JSON. */
export function trClaudeCommand(p: { roundId: string; no: number; lang: string; author?: string; fixes: number; comments: number; notes: number; exportUrl?: string }): string {
  const code = isTrLang(p.lang) ? TR_LANG_NAMES[p.lang].code : String(p.lang).toUpperCase();
  const parts = [trFixesPl(p.fixes)];
  if (p.comments) parts.push(trCommentsPl(p.comments));
  if (p.notes) parts.push(trNotesPl(p.notes));
  const who = p.author ? `, tłumacz: ${p.author}` : '';
  const src = p.exportUrl
    ? `Eksport: ${p.exportUrl}`
    : 'Eksport: plik JSON w załączniku (panel ▸ Ustawienia ▸ Tłumaczenia ▸ „Pobierz eksport JSON”).';
  return [
    `Wdróż poprawki tłumaczeń: tura ${p.roundId} (nr ${p.no}, ${code}, ${parts.join(', ')}${who}).`,
    src,
    'Procedura: session_notes.md ▸ „Poprawki tłumaczeń od tłumaczy — procedura wdrażania tury” (skrypt deploy/apply-translation-fixes.mjs, najpierw --dry-run).',
  ].join('\n');
}

/** Temat maila do organizatora po „Gotowe”. */
export function trMailSubject(lang: string, fixes: number): string {
  const name = isTrLang(lang) ? TR_LANG_NAMES[lang].pl : String(lang);
  return `Tłumaczenia: ${name} — tura gotowa do wdrożenia (${trFixesPl(fixes)})`;
}

/** Czyści tekst wpisany przez tłumacza: tekst, bez znaków sterujących (poza nowym wierszem), przycięty do limitu. */
export function trCleanText(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').slice(0, max);
}

/** Lista „do szczególnej uwagi” wpisana w panelu: wiersze `id | uwaga`. */
export function trParseAttention(text: unknown): Array<{ id: string; note: string }> {
  const out: Array<{ id: string; note: string }> = [];
  for (const line of String(text ?? '').split('\n')) {
    const t = line.trim();
    if (!t) continue;
    const cut = t.indexOf('|');
    const id = (cut < 0 ? t : t.slice(0, cut)).trim();
    const note = cut < 0 ? '' : t.slice(cut + 1).trim().slice(0, 600);
    if (isTrPhraseId(id) && !out.some((x) => x.id === id) && out.length < 200) out.push({ id, note });
  }
  return out;
}
