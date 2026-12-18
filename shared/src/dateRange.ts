/**
 * Zakres dat wydarzenia w języku gościa — jedno miejsce dla frontu (`formatDateRange`) i maili zaproszeń.
 *  - pl / en / it: „22 sierpnia – 27 sierpnia 2027” (jak dotąd: dzień i miesiąc – pełna data końca),
 *  - zh: „2027年8月22日–27日” (ten sam miesiąc), „2027年8月22日–9月3日” (ten sam rok), pełne daty przy zmianie roku,
 *  - ko: „2027년 8월 22일–27일”, „2027년 8월 22일–9월 3일”, pełne daty przy zmianie roku.
 * `timeZone` puste = strefa urządzenia (front, jak dotąd); w API podawać 'Europe/Warsaw'.
 * Plik bez importów wykonywalnych (lustro: api/src/_shared/dateRange.ts).
 */

const BCP47: Record<string, string> = { pl: 'pl-PL', en: 'en-GB', it: 'it-IT', ko: 'ko-KR', zh: 'zh-CN' };

/** Kod języka (pl / en / it / ko / zh; także „zh-Hans”, „en-GB”) → locale do `Intl`; nieznany → polski. */
export function dateLocaleOf(lng?: string | null): string {
  return BCP47[String(lng ?? 'pl').slice(0, 2).toLowerCase()] ?? 'pl-PL';
}

function ymd(d: Date, timeZone?: string): { y: number; m: number; d: number } {
  if (!timeZone) return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() };
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(d);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return { y: n('year'), m: n('month'), d: n('day') };
}

export function dateRangeText(start: Date | string | null | undefined, end?: Date | string | null, lng?: string | null, timeZone?: string): string {
  if (!start) return '';
  const s = start instanceof Date ? start : new Date(start);
  if (Number.isNaN(s.getTime())) return '';
  const e0 = end ? (end instanceof Date ? end : new Date(end)) : s;
  const e = Number.isNaN(e0.getTime()) ? s : e0;
  const lang = String(lng ?? 'pl').slice(0, 2).toLowerCase();
  const a = ymd(s, timeZone);
  const b = ymd(e, timeZone);
  const sameDay = a.y === b.y && a.m === b.m && a.d === b.d;

  if (lang === 'zh') {
    const full = (p: typeof a) => `${p.y}年${p.m}月${p.d}日`;
    if (sameDay) return full(a);
    if (a.y !== b.y) return `${full(a)}–${full(b)}`;
    return a.m === b.m ? `${full(a)}–${b.d}日` : `${full(a)}–${b.m}月${b.d}日`;
  }
  if (lang === 'ko') {
    const full = (p: typeof a) => `${p.y}년 ${p.m}월 ${p.d}일`;
    if (sameDay) return full(a);
    if (a.y !== b.y) return `${full(a)}–${full(b)}`;
    return a.m === b.m ? `${full(a)}–${b.d}일` : `${full(a)}–${b.m}월 ${b.d}일`;
  }
  const loc = dateLocaleOf(lang);
  const tz = timeZone ? { timeZone } : {};
  const full = (d: Date) => d.toLocaleDateString(loc, { day: 'numeric', month: 'long', year: 'numeric', ...tz });
  if (sameDay) return full(s);
  return `${s.toLocaleDateString(loc, { day: 'numeric', month: 'long', ...tz })} – ${full(e)}`;
}
