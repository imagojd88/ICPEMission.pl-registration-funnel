#!/usr/bin/env node
/**
 * Nanosi poprawki tłumaczeń z eksportu tury (panel ▸ Ustawienia ▸ Tłumaczenia ▸ „Pobierz eksport JSON”
 * albo GET /translations/export/<tura>?k=<klucz odczytu>) na pliki repo. Czysty Node, bez zależności.
 *
 *   node deploy/apply-translation-fixes.mjs <eksport.json> --dry-run     # tylko raport, niczego nie zapisuje
 *   node deploy/apply-translation-fixes.mjs <eksport.json>               # zapisuje pliki
 *   … --root <katalog repo>   (domyślnie katalog nad deploy/)
 *
 * Zasady bezpieczeństwa:
 *   - `locale:<klucz>` → app/src/locales/<język>.json: zmiana TYLKO, gdy wartość w repo = „bylo”
 *     i zestaw zmiennych {{…}} zgadza się ze wzorcem EN (albo z dotychczasowym tekstem); formatowanie pliku zostaje.
 *   - `mail:*` / `shared:*` → plik .ts: napis jest odnajdywany tym samym analizatorem, który buduje katalog
 *     (deploy/translation-catalog.cjs); zmiana tylko, gdy tekst w repo = „bylo”, a zestaw `${…}` się nie zmienia.
 *     Gdy analizator nie znajdzie pozycji — zamiana tylko, jeśli fragment występuje w pliku DOKŁADNIE raz.
 *     Pliki shared/src/* są nanoszone także w lustrze api/src/_shared/*.
 *   - pozycje z samym komentarzem i uwagi ogólne są tylko wypisywane.
 * Po naniesieniu: testy, `tsc`, build (session_notes.md ▸ „Poprawki tłumaczeń od tłumaczy — procedura wdrażania tury”).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const lib = require('./translation-catalog.cjs');
const { LANGS, buildCatalog, encodeLiteral, sameVars, extractVars } = lib;

/** Położenie wartości (napisu) pod ścieżką kluczy w tekście JSON: { start, end } albo null. */
export function findJsonStringSpan(text, keys) {
  let i = 0;
  let found = null;
  const ws = () => { while (i < text.length && /\s/.test(text[i])) i += 1; };
  const str = () => {
    const s = i;
    i += 1;
    while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
    i += 1;
    return [s, i];
  };
  const value = (pathNow) => {
    ws();
    const c = text[i];
    if (c === '"') {
      const [s, e] = str();
      if (pathNow.length === keys.length && pathNow.every((k, n) => k === keys[n])) found = { start: s, end: e };
      return;
    }
    if (c === '{') {
      i += 1;
      ws();
      if (text[i] === '}') { i += 1; return; }
      for (;;) {
        ws();
        const [ks, ke] = str();
        const key = JSON.parse(text.slice(ks, ke));
        ws();
        i += 1; // :
        value([...pathNow, key]);
        ws();
        if (text[i] === ',') { i += 1; continue; }
        i += 1; // }
        return;
      }
    }
    if (c === '[') {
      i += 1;
      ws();
      if (text[i] === ']') { i += 1; return; }
      for (let n = 0; ; n += 1) {
        value([...pathNow, `[${n}]`]);
        ws();
        if (text[i] === ',') { i += 1; continue; }
        i += 1;
        return;
      }
    }
    while (i < text.length && !/[,}\]\s]/.test(text[i])) i += 1; // liczba / true / false / null
  };
  value([]);
  return found;
}

const getPath = (obj, keys) => keys.reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), obj);
const short = (s) => { const t = String(s).replace(/\n/g, '⏎'); return t.length > 160 ? `${t.slice(0, 157)}…` : t; };

function applyLocale(root, e, dryRun, cache) {
  const key = e.id.slice('locale:'.length);
  const keys = key.split('.');
  const rel = `app/src/locales/${e.jezyk}.json`;
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) return { ok: false, reason: `brak pliku ${rel}` };
  const text = cache.get(abs) ?? fs.readFileSync(abs, 'utf8');
  const json = JSON.parse(text);
  const cur = getPath(json, keys);
  if (typeof cur !== 'string') return { ok: false, reason: `klucz „${key}” nie istnieje w ${rel} albo nie jest tekstem — dopisz ręcznie`, file: rel };
  if (cur === e.ma_byc) return { ok: true, already: true, file: rel };
  if (cur !== e.bylo) return { ok: false, reason: `wartość w repo różni się od „bylo” (fraza zmieniła się po propozycji tłumacza) — w repo: „${short(cur)}”`, file: rel };
  const enAbs = path.join(root, 'app/src/locales/en.json');
  const en = fs.existsSync(enAbs) ? getPath(JSON.parse(cache.get(enAbs) ?? fs.readFileSync(enAbs, 'utf8')), keys) : undefined;
  if (!((typeof en === 'string' && sameVars(e.ma_byc, en)) || sameVars(e.ma_byc, cur))) {
    return { ok: false, reason: `zmienne {{…}} niezgodne ze wzorcem EN: oczekiwane ${JSON.stringify(extractVars(typeof en === 'string' ? en : cur))}, w propozycji ${JSON.stringify(extractVars(e.ma_byc))}`, file: rel };
  }
  const span = findJsonStringSpan(text, keys);
  if (!span || JSON.parse(text.slice(span.start, span.end)) !== cur) return { ok: false, reason: 'nie udało się wskazać wartości w pliku (nietypowe formatowanie)', file: rel };
  const next = text.slice(0, span.start) + JSON.stringify(e.ma_byc) + text.slice(span.end);
  // kontrola: po zamianie różni się dokładnie ta jedna wartość
  const after = JSON.parse(next);
  const expected = JSON.parse(text);
  let o = expected;
  for (const k of keys.slice(0, -1)) o = o[k];
  o[keys[keys.length - 1]] = e.ma_byc;
  if (JSON.stringify(after) !== JSON.stringify(expected)) return { ok: false, reason: 'kontrola po zamianie nie przeszła — plik nietknięty', file: rel };
  cache.set(abs, next);
  if (!dryRun) fs.writeFileSync(abs, next);
  return { ok: true, file: rel, key };
}

/** Zamiana w jednym pliku .ts: napisy pozycji `item` w języku `lang`. Zwraca nowy tekst. */
function replaceInSource(src, item, lang, text) {
  const spans = item.locs.map((l) => l[lang]).filter(Boolean).sort((a, b) => b.start - a.start);
  let out = src;
  for (const s of spans) out = out.slice(0, s.start) + encodeLiteral(text, s.quote) + out.slice(s.end);
  return out;
}

function findSourceItem(root, rel, kind, e) {
  const r = lib.sourceItems(root, rel, kind);
  let item = r.items.find((it) => it.id === e.id && it.values[e.jezyk] === e.bylo);
  if (!item) {
    const same = r.items.filter((it) => it.values[e.jezyk] === e.bylo);
    if (same.length === 1) item = same[0];
  }
  return { item, src: r.src, count: r.items.length };
}

/** Awaryjnie: fragment „bylo” (jako napis w kodzie) występuje w pliku dokładnie raz. */
function replaceExactlyOnce(src, e) {
  const hits = [];
  for (const q of ["'", '"', '`']) {
    const lit = encodeLiteral(e.bylo, q);
    let at = src.indexOf(lit);
    while (at >= 0) { hits.push({ at, lit, q }); at = src.indexOf(lit, at + 1); }
  }
  if (hits.length !== 1) return { n: hits.length };
  const h = hits[0];
  return { n: 1, next: src.slice(0, h.at) + encodeLiteral(e.ma_byc, h.q) + src.slice(h.at + h.lit.length) };
}

function applySource(root, e, dryRun, tmpRoot) {
  const kind = e.id.split(':')[0];
  // pliki, w których szukamy: wskazany w eksporcie, potem wszystkie z katalogu (gdyby plik zmienił nazwę)
  const catalog = buildCatalog(tmpRoot ?? root, { withLocs: true });
  const known = catalog.items.find((it) => it.id === e.id);
  const rel = e.plik || (known && known.file);
  if (!rel) return { ok: false, reason: 'nie wiadomo, w którym pliku jest ta pozycja (brak „plik” w eksporcie, id nieznane w katalogu)' };
  const targets = [rel];
  if (rel.startsWith('shared/src/')) targets.push(rel.replace('shared/src/', 'api/src/_shared/'));
  if (!sameVars(e.ma_byc, e.bylo)) {
    return { ok: false, file: rel, reason: `znaczniki \${…} niezgodne z dotychczasowym tekstem: oczekiwane ${JSON.stringify(extractVars(e.bylo))}, w propozycji ${JSON.stringify(extractVars(e.ma_byc))}` };
  }
  const writes = [];
  const notes = [];
  for (const t of targets) {
    const abs = path.join(root, t);
    if (!fs.existsSync(abs)) {
      if (t === rel) return { ok: false, file: rel, reason: `brak pliku ${t}` };
      notes.push(`brak lustra ${t} — pominięte`);
      continue;
    }
    const { item, src } = findSourceItem(root, t, kind, e);
    let next = null;
    let how = '';
    let line = e.wiersz;
    if (item) {
      next = replaceInSource(src, item, e.jezyk, e.ma_byc);
      how = item.occ > 1 ? `analizator, ${item.occ} wystąpienia` : 'analizator';
      line = item.line;
    } else {
      const raw = fs.readFileSync(abs, 'utf8');
      const already = lib.sourceItems(root, t, kind).items.some((it) => it.values[e.jezyk] === e.ma_byc);
      if (already) { notes.push(`${t}: już naniesione`); continue; }
      const once = replaceExactlyOnce(raw, e);
      if (once.n !== 1) {
        return { ok: false, file: t, reason: once.n === 0 ? `fragmentu „bylo” nie ma w ${t} (fraza zmieniła się po propozycji tłumacza)` : `fragment „bylo” występuje w ${t} ${once.n} razy — zamień ręcznie` };
      }
      next = once.next;
      how = 'fragment występuje dokładnie raz';
    }
    writes.push({ abs, next, t, how, line });
  }
  if (!writes.length) return { ok: true, already: true, file: rel, notes };
  for (const w of writes) {
    // kontrola: po zamianie analizator widzi nowy tekst i tyle samo pozycji co przedtem
    const before = lib.scanSource(fs.readFileSync(w.abs, 'utf8')).items.length;
    const after = lib.scanSource(w.next);
    if (after.items.length !== before || !after.items.some((it) => it.values[e.jezyk] === e.ma_byc)) {
      return { ok: false, file: w.t, reason: 'kontrola po zamianie nie przeszła (analizator nie widzi nowego tekstu) — plik nietknięty' };
    }
  }
  if (!dryRun) for (const w of writes) fs.writeFileSync(w.abs, w.next);
  return { ok: true, file: rel, files: writes.map((w) => `${w.t}:${w.line ?? '?'} (${w.how})`), notes, pending: dryRun ? writes : null };
}

/**
 * Nanosi eksport. Zwraca raport { applied, already, skipped, comments, notes }.
 * W trybie próbnym kolejne pozycje tego samego pliku .ts są sprawdzane względem stanu repo (bez kumulacji) —
 * dwie poprawki tej samej frazy w jednym eksporcie się nie zdarzają (jedna propozycja na frazę i tłumacza).
 */
export function applyFixes(exp, opts = {}) {
  const root = path.resolve(opts.root ?? lib.defaultRoot());
  const dryRun = !!opts.dryRun;
  if (!exp || exp.format !== 'icpe-translation-fixes' || !Array.isArray(exp.poprawki)) {
    throw new Error('To nie jest eksport poprawek tłumaczeń (brak pola format = "icpe-translation-fixes").');
  }
  const report = { root, dryRun, tura: exp.tura ?? null, applied: [], already: [], skipped: [], comments: [], notes: Array.isArray(exp.uwagi_ogolne) ? exp.uwagi_ogolne.map(String) : [], pominiete: Array.isArray(exp.pominiete) ? exp.pominiete : [] };
  const cache = new Map();
  for (const e of exp.poprawki) {
    const head = { id: String(e.id), jezyk: String(e.jezyk), autor: String(e.autor ?? ''), bylo: e.bylo, ma_byc: e.ma_byc, komentarz: String(e.komentarz ?? '') };
    if (e.ma_byc == null || e.ma_byc === '') {
      if (head.komentarz) report.comments.push(head);
      continue;
    }
    if (typeof e.id !== 'string' || typeof e.bylo !== 'string' || typeof e.ma_byc !== 'string' || !LANGS.includes(e.jezyk)) {
      report.skipped.push({ ...head, reason: 'niepoprawny wpis eksportu (id / jezyk / bylo / ma_byc)' });
      continue;
    }
    if (e.ma_byc.length > 4000) { report.skipped.push({ ...head, reason: 'tekst dłuższy niż 4000 znaków' }); continue; }
    let res;
    try {
      if (e.id.startsWith('locale:')) res = applyLocale(root, e, dryRun, cache);
      else if (e.id.startsWith('mail:') || e.id.startsWith('shared:')) res = applySource(root, e, dryRun);
      else res = { ok: false, reason: 'nieznany rodzaj pozycji' };
    } catch (err) {
      res = { ok: false, reason: `błąd: ${err && err.message ? err.message : err}` };
    }
    if (!res.ok) report.skipped.push({ ...head, reason: res.reason, file: res.file });
    else if (res.already) report.already.push({ ...head, file: res.file });
    else report.applied.push({ ...head, file: res.file, files: res.files ?? [res.file], notes: res.notes ?? [] });
  }
  return report;
}

export function formatReport(r) {
  const L = [];
  const t = r.tura;
  L.push(`Poprawki tłumaczeń${t ? ` — tura ${t.id} (nr ${t.nr}, ${String(t.jezyk).toUpperCase()}, ${t.autor || 'tłumacz'})` : ''}${r.dryRun ? '  [TRYB PRÓBNY — nic nie zapisano]' : ''}`);
  L.push(`Repo: ${r.root}`);
  L.push('');
  L.push(`${r.dryRun ? 'DO NANIESIENIA' : 'NANIESIONE'}: ${r.applied.length}`);
  for (const a of r.applied) {
    L.push(`  ✓ ${a.id} [${a.jezyk}] → ${a.files.join('; ')}`);
    L.push(`      było:    ${short(a.bylo)}`);
    L.push(`      ma być:  ${short(a.ma_byc)}`);
    for (const n of a.notes) L.push(`      uwaga: ${n}`);
    if (a.komentarz) L.push(`      komentarz tłumacza: ${short(a.komentarz)}`);
  }
  if (r.already.length) {
    L.push('');
    L.push(`JUŻ W REPO (bez zmian): ${r.already.length}`);
    for (const a of r.already) L.push(`  = ${a.id} [${a.jezyk}] ${a.file ?? ''}`);
  }
  L.push('');
  L.push(`POMINIĘTE: ${r.skipped.length}`);
  for (const s of r.skipped) {
    L.push(`  ✗ ${s.id} [${s.jezyk}]${s.file ? ` ${s.file}` : ''}: ${s.reason}`);
    L.push(`      było:    ${short(s.bylo)}`);
    L.push(`      ma być:  ${short(s.ma_byc)}`);
  }
  if (r.comments.length) {
    L.push('');
    L.push(`KOMENTARZE BEZ ZMIANY TEKSTU (do przeczytania): ${r.comments.length}`);
    for (const c of r.comments) L.push(`  • ${c.id} [${c.jezyk}] ${c.autor ? `(${c.autor}) ` : ''}${short(c.komentarz)}`);
  }
  if (r.notes.length) {
    L.push('');
    L.push(`UWAGI OGÓLNE TŁUMACZA: ${r.notes.length}`);
    for (const n of r.notes) L.push(`  • ${String(n).replace(/\n/g, '\n    ')}`);
  }
  if (r.pominiete.length) {
    L.push('');
    L.push(`W EKSPORCIE OZNACZONE JAKO POMINIĘTE (odrzucone / nieaktualne w panelu): ${r.pominiete.length}`);
    for (const p of r.pominiete) L.push(`  – ${p.id}: ${p.status}${p.powod ? ` — ${p.powod}` : ''}`);
  }
  L.push('');
  L.push(r.dryRun
    ? 'Dalej: uruchom bez --dry-run, potem testy shared, tsc (app + api z prawdziwymi typami Prisma), build frontu.'
    : 'Dalej: testy shared, tsc (app + api z prawdziwymi typami Prisma), build frontu; push (+ Manual Deploy icpe-api, gdy zmieniły się maile albo shared).');
  return L.join('\n');
}

function main(argv) {
  const args = argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const rootAt = args.indexOf('--root');
  const root = rootAt >= 0 ? args[rootAt + 1] : undefined;
  const file = args.find((a, n) => !a.startsWith('--') && (rootAt < 0 || n !== rootAt + 1));
  if (!file) {
    console.error('Użycie: node deploy/apply-translation-fixes.mjs <eksport.json> [--dry-run] [--root <katalog repo>]');
    process.exit(2);
  }
  let exp;
  try { exp = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { console.error(`Nie udało się wczytać ${file}: ${e.message}`); process.exit(2); }
  let report;
  try { report = applyFixes(exp, { root, dryRun }); } catch (e) { console.error(e.message); process.exit(2); }
  console.log(formatReport(report));
  if (args.includes('--json')) console.log(`\n${JSON.stringify(report, null, 2)}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main(process.argv);
