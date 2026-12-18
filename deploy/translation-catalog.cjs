'use strict';
/**
 * Katalog FRAZ SYSTEMOWYCH dla formularza „Zgłoś poprawki tłumaczenia” (panel ▸ Ustawienia ▸ Tłumaczenia).
 * Czysty Node, bez zależności. Źródło prawdy = pliki repo:
 *   - app/src/locales/<lang>.json                       → pozycje `locale:<klucz.z.kropkami>`
 *   - api/src/notifications/notifications.service.ts    → pozycje `mail:<typ>:<nr>` (analiza ŹRÓDŁA, bez uruchamiania wysyłki)
 *   - shared/src/*.ts (bez testów)                      → pozycje `shared:<plik>:<nr>` (słowniki per język)
 * Rozpoznawane zapisy tekstów per język w plikach .ts:
 *   A) obiekt `{ pl: '…', en: '…', it: '…', ko: '…', zh: '…' }` (także `L(lang, {…})`, także bez `pl`),
 *   B) obiekt `{ pl: { KOD: '…' }, en: { KOD: '…' } }`,
 *   C) `switch (lang) { case 'en': return '…'; … default: return '…'; }` (default = pl).
 * Wartość może być wyrażeniem (tablica, operator warunkowy): każdy napis w wyrażeniu to osobna pozycja,
 * o ile wszystkie języki mają tyle samo napisów; inaczej pozycja trafia na listę `unparsed`.
 * `${…}` w szablonach to chronione znaczniki — tłumacz ich nie zmienia.
 * Używają tego: deploy/build-translation-catalog.cjs (build API), api/src/translations (start API),
 * deploy/apply-translation-fixes.mjs (wdrażanie poprawek), shared/src/translations.test.ts.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const LANGS = ['pl', 'en', 'it', 'ko', 'zh'];
const MAIL_FILE = 'api/src/notifications/notifications.service.ts';
const ATTENTION_FILE = 'docs/25-tlumaczenia-do-uwagi.json';

/** Prefiks klucza locale → opis grupy (PL / EN) i zakres. `staff` = ekrany obsługi, domyślnie ukryte. */
const LOCALE_GROUPS = {
  landing: { pl: 'Strona zapisów — nagłówek i informacje o wydarzeniu', en: 'Registration page — header and event information' },
  lp: { pl: 'Strona wydarzenia (landing) — teksty systemowe', en: 'Event landing page — system texts' },
  countdown: { pl: 'Odliczanie do startu zapisów', en: 'Countdown to the opening of registration' },
  waitlist: { pl: 'Lista oczekujących („Powiadom mnie”)', en: 'Waiting list ("Notify me")' },
  spotwl: { pl: 'Komplet miejsc — lista oczekujących (formularz, okno „za mało miejsc”, zaproszenie, wypisanie się)', en: 'Fully booked — waiting list (form, "not enough places" dialog, invitation, leaving the list)' },
  nav: { pl: 'Formularz — nawigacja', en: 'Form — navigation' },
  stepper: { pl: 'Formularz — nazwy kroków', en: 'Form — step names' },
  draft: { pl: 'Formularz — niedokończone zgłoszenie (szkic)', en: 'Form — unfinished registration (draft)' },
  applicant: { pl: 'Formularz — krok „Twoje dane” (zgłaszający)', en: 'Form — step "Your details" (applicant)' },
  community: { pl: 'Formularz — pole „Wspólnota”', en: 'Form — "Community" field' },
  participants: { pl: 'Formularz — krok „Uczestnicy”', en: 'Form — step "Participants"' },
  prefs: { pl: 'Formularz — krok „Preferencje i alergie”', en: 'Form — step "Preferences and allergies"' },
  decl: { pl: 'Deklaracja udziału w wydarzeniu towarzyszącym', en: 'Accompanying-event declaration (opt-in)' },
  room: { pl: 'Formularz — krok „Nocleg / pokój”', en: 'Form — step "Accommodation / room"' },
  options: { pl: 'Formularz — krok „Opcje i zgody”', en: 'Form — step "Options and consents"' },
  payment_method: { pl: 'Formularz — wybór sposobu płatności', en: 'Form — choice of payment method' },
  summary: { pl: 'Formularz — podsumowanie', en: 'Form — summary' },
  success: { pl: 'Ekran po wysłaniu zgłoszenia', en: 'Screen shown after submitting the registration' },
  cash: { pl: 'Ekran po zgłoszeniu — płatność gotówką', en: 'After submission — cash payment' },
  leader: { pl: 'Ekran po zgłoszeniu — zaliczka u lidera', en: 'After submission — deposit paid to the community leader' },
  pay: { pl: 'Płatności: harmonogram, płatność kartą / online, powrót z płatności', en: 'Payments: schedule, card / online payment, return from payment' },
  apierr: { pl: 'Komunikaty błędów (rejestracja, płatność, zmiana noclegu) — tłumaczenia kodów z API', en: 'Error messages (registration, payment, accommodation change) — translations of API error codes' },
  manage: { pl: 'Strona zgłoszenia (link z maila) — podgląd i zmiana noclegu', en: '"Your registration" page (link from the e-mail) — view and change accommodation' },
  guest: { pl: 'Strona „Zaproś gościa”', en: '"Invite a guest" page' },
  invite: { pl: 'Zaproszenie imienne — potwierdzenie udziału', en: 'Personal invitation — confirming attendance' },
  rsvp: { pl: 'Zapis jednym kliknięciem (RSVP)', en: 'One-click sign-up (RSVP)' },
  home: { pl: 'Lista wydarzeń (strona główna)', en: 'Event list (home page)' },
  content: { pl: 'Bloki treści: goście specjalni, prelegenci', en: 'Content blocks: special guests, speakers' },
  common: { pl: 'Wspólne przyciski i komunikaty', en: 'Common buttons and messages' },
  desk: { pl: 'Recepcja — stanowisko przyjęć (obsługa: PL / EN / IT)', en: 'Check-in desk (staff screen: PL / EN / IT)', staff: ['ko', 'zh'] },
  admin: { pl: 'Panel administratora — menu (poza zakresem)', en: 'Admin panel — menu (out of scope)', staff: LANGS },
};
const LOCALE_ORDER = Object.keys(LOCALE_GROUPS);

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ── locale ───────────────────────────────────────────────────────────────────────────────────

function flattenLocale(obj, prefix, out) {
  for (const k of Object.keys(obj)) {
    const v = obj[k];
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flattenLocale(v, key, out);
    else out[key] = v;
  }
  return out;
}

function localeItems(root) {
  const flat = {};
  for (const l of LANGS) {
    const file = path.join(root, 'app/src/locales', `${l}.json`);
    flat[l] = fs.existsSync(file) ? flattenLocale(JSON.parse(fs.readFileSync(file, 'utf8')), '', {}) : {};
  }
  const keys = [];
  const seen = new Set();
  for (const l of LANGS) for (const k of Object.keys(flat[l])) if (!seen.has(k)) { seen.add(k); keys.push(k); }
  const items = keys.map((k) => {
    const prefix = k.split('.')[0];
    const g = LOCALE_GROUPS[prefix];
    const values = {};
    let list = false;
    for (const l of LANGS) {
      const v = flat[l][k];
      if (typeof v === 'string') values[l] = v;
      else if (Array.isArray(v)) { values[l] = v.map(String).join('\n'); list = true; }
      else if (v != null) values[l] = String(v);
    }
    const it = { id: `locale:${k}`, kind: 'locale', group: `locale:${prefix}`, key: k, values };
    if (g && g.staff) it.staff = g.staff.slice();
    // Lista (tablica) w pliku locale — tylko do wglądu (jedyna: nieużywane `prefs.diets`).
    if (list) it.readonly = 'list';
    return it;
  });
  const groups = {};
  for (const it of items) {
    const prefix = it.group.slice('locale:'.length);
    if (groups[it.group]) continue;
    const g = LOCALE_GROUPS[prefix];
    const order = LOCALE_ORDER.indexOf(prefix);
    groups[it.group] = {
      pl: g ? g.pl : `Interfejs — sekcja „${prefix}”`, en: g ? g.en : `Interface — section "${prefix}"`,
      order: order < 0 ? 900 : order, known: !!g,
    };
  }
  return { items, groups, counts: Object.fromEntries(LANGS.map((l) => [l, Object.keys(flat[l]).length])) };
}

// ── analiza źródeł .ts ───────────────────────────────────────────────────────────────────────

const REGEX_PREV = new Set('(,=:[!&|?{};+-*%<>~^'.split(''));
const REGEX_WORDS = /(?:^|[^\w$])(?:return|typeof|case|in|of|do|else|void|throw|new|delete|instanceof)$/;

/** Koniec napisu w apostrofach / cudzysłowie zaczynającego się w `i` (indeks ZA zamykającym znakiem). */
function endOfQuote(src, i) {
  const q = src[i];
  let j = i + 1;
  while (j < src.length) {
    const c = src[j];
    if (c === '\\') { j += 2; continue; }
    if (c === q || c === '\n') return j + 1;
    j += 1;
  }
  return src.length;
}
/** Koniec szablonu `…` zaczynającego się w `i` (z zagnieżdżonymi `${…}`). */
function endOfTemplate(src, i) {
  let j = i + 1;
  while (j < src.length) {
    const c = src[j];
    if (c === '\\') { j += 2; continue; }
    if (c === '`') return j + 1;
    if (c === '$' && src[j + 1] === '{') { j = endOfBraces(src, j + 1); continue; }
    j += 1;
  }
  return src.length;
}
/** Koniec bloku `{…}` zaczynającego się w `i` (indeks ZA `}`), z pominięciem napisów i komentarzy. */
function endOfBraces(src, i) {
  let depth = 0;
  let j = i;
  while (j < src.length) {
    const n = skipAtom(src, j);
    if (n > j) { j = n; continue; }
    const c = src[j];
    if (c === '{') depth += 1;
    else if (c === '}') { depth -= 1; if (depth === 0) return j + 1; }
    j += 1;
  }
  return src.length;
}
function prevSignificant(src, i) {
  let j = i - 1;
  while (j >= 0 && /\s/.test(src[j])) j -= 1;
  return j;
}
/** Jeśli w `i` zaczyna się napis, szablon, komentarz albo wyrażenie regularne — zwraca indeks za nim; inaczej `i`. */
function skipAtom(src, i) {
  const c = src[i];
  if (c === "'" || c === '"') return endOfQuote(src, i);
  if (c === '`') return endOfTemplate(src, i);
  if (c === '/') {
    const d = src[i + 1];
    if (d === '/') { const e = src.indexOf('\n', i); return e < 0 ? src.length : e; }
    if (d === '*') { const e = src.indexOf('*/', i + 2); return e < 0 ? src.length : e + 2; }
    const p = prevSignificant(src, i);
    const isRegex = p < 0 || REGEX_PREV.has(src[p]) || REGEX_WORDS.test(src.slice(Math.max(0, p - 12), p + 1));
    if (isRegex) {
      let j = i + 1;
      let cls = false;
      while (j < src.length) {
        const ch = src[j];
        if (ch === '\\') { j += 2; continue; }
        if (ch === '\n') return i + 1; // to jednak nie było wyrażenie regularne
        if (ch === '[') cls = true;
        else if (ch === ']') cls = false;
        else if (ch === '/' && !cls) return j + 1;
        j += 1;
      }
    }
  }
  return i;
}

function unescapeQuoted(raw) {
  return raw.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|\r?\n|[\s\S])/g, (m, e) => {
    if (e[0] === 'u') return String.fromCodePoint(parseInt(e.replace(/[u{}]/g, ''), 16));
    if (e[0] === 'x') return String.fromCharCode(parseInt(e.slice(1), 16));
    if (e === 'n') return '\n';
    if (e === 't') return '\t';
    if (e === 'r') return '\r';
    if (e === '\n' || e === '\r\n') return '';
    return e;
  });
}
/** Treść szablonu: usuwa ucieczki POZA `${…}`, same `${…}` zostawia dosłownie. */
function cookTemplate(raw) {
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const c = raw[i];
    if (c === '$' && raw[i + 1] === '{') {
      const e = endOfBraces(raw, i + 1);
      out += raw.slice(i, e);
      i = e;
    } else if (c === '\\') {
      out += unescapeQuoted(raw.slice(i, i + 2));
      i += 2;
    } else { out += c; i += 1; }
  }
  return out;
}
/** Zapis tekstu z powrotem jako napis źródłowy w tym samym rodzaju cudzysłowu. */
function encodeLiteral(text, quote) {
  if (quote === '`') {
    let out = '';
    let i = 0;
    while (i < text.length) {
      const c = text[i];
      if (c === '$' && text[i + 1] === '{') {
        const e = endOfBraces(text, i + 1);
        out += text.slice(i, e);
        i = e;
        continue;
      }
      if (c === '\\') out += '\\\\';
      else if (c === '`') out += '\\`';
      else if (c === '\n') out += '\\n';
      else out += c;
      i += 1;
    }
    return `\`${out}\``;
  }
  const esc = text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '').split(quote).join(`\\${quote}`);
  return `${quote}${esc}${quote}`;
}

/** Napisy w wyrażeniu `src[s..e)` (bez tych wewnątrz `${…}` szablonów). */
function literalsIn(src, s, e) {
  const out = [];
  let i = s;
  while (i < e) {
    const c = src[i];
    if (c === "'" || c === '"') {
      const end = endOfQuote(src, i);
      out.push({ start: i, end, quote: c, value: unescapeQuoted(src.slice(i + 1, end - 1)) });
      i = end;
      continue;
    }
    if (c === '`') {
      const end = endOfTemplate(src, i);
      out.push({ start: i, end, quote: '`', value: cookTemplate(src.slice(i + 1, end - 1)) });
      i = end;
      continue;
    }
    const n = skipAtom(src, i);
    i = n > i ? n : i + 1;
  }
  return out;
}
const hasLetter = (s) => /\p{L}/u.test(s.replace(/\$\{[^]*?\}/g, ''));
/** Napis „tekstowy”: ma literę albo chroniony znacznik `${…}` (sama interpunkcja i puste napisy odpadają). */
const textLiterals = (src, s, e) => literalsIn(src, s, e).filter((l) => l.value !== '' && (hasLetter(l.value) || l.value.includes('${')));

/**
 * Obiekt `{ klucz: wyrażenie, … }` zaczynający się w `i`. Zwraca `{ end, entries: [{ key, vs, ve }] }` albo null,
 * gdy to nie jest prosty literał obiektu (rozproszenie `...`, skrót właściwości, metoda, blok kodu).
 */
function parseObject(src, i) {
  const end = endOfBraces(src, i);
  const entries = [];
  let j = i + 1;
  const stop = end - 1;
  while (j < stop) {
    // pomiń odstępy i komentarze
    for (;;) {
      while (j < stop && /\s/.test(src[j])) j += 1;
      if (src[j] === '/' && (src[j + 1] === '/' || src[j + 1] === '*')) { j = skipAtom(src, j); continue; }
      break;
    }
    if (j >= stop) break;
    const m = /^(?:([A-Za-z_$][\w$]*)|'([^'\\\n]*)'|"([^"\\\n]*)")\s*:/.exec(src.slice(j, j + 200));
    if (!m) return null;
    const key = m[1] ?? m[2] ?? m[3];
    const vs = j + m[0].length;
    let k = vs;
    let depth = 0;
    while (k < stop) {
      const n = skipAtom(src, k);
      if (n > k) { k = n; continue; }
      const c = src[k];
      if (c === '(' || c === '[' || c === '{') depth += 1;
      else if (c === ')' || c === ']' || c === '}') depth -= 1;
      else if (c === ',' && depth === 0) break;
      else if (c === ';' && depth === 0) return null; // typ / blok kodu, nie literał obiektu
      k += 1;
    }
    entries.push({ key, vs, ve: k });
    j = k + 1;
  }
  return { end, entries };
}
const trimSpan = (src, s, e) => {
  while (s < e && /\s/.test(src[s])) s += 1;
  while (e > s && /\s/.test(src[e - 1])) e -= 1;
  return [s, e];
};

const LOCALE_CODE = /^[a-z]{2}(?:[-_][A-Za-z]{2,4})?$/;

/** Z wyrażeń per język robi pozycje (jedna na napis) albo wpis „nie udało się sparsować”. */
function buildGroup(src, exprs, meta, out) {
  const langs = Object.keys(exprs);
  const lits = {};
  for (const l of langs) lits[l] = textLiterals(src, exprs[l][0], exprs[l][1]);
  const counts = langs.map((l) => lits[l].length);
  const max = Math.max(...counts);
  if (max === 0) return;
  if (langs.every((l) => lits[l].every((x) => LOCALE_CODE.test(x.value)))) return; // mapy kodów (pl_PL, en-GB)
  if (counts.some((c) => c !== max)) {
    out.unparsed.push({ ...meta, reason: 'różna liczba napisów w językach', exprs: Object.fromEntries(langs.map((l) => [l, src.slice(exprs[l][0], exprs[l][1]).trim()])) });
    return;
  }
  for (let n = 0; n < max; n += 1) {
    if (!langs.some((l) => hasLetter(lits[l][n].value))) continue; // same znaczniki / interpunkcja we wszystkich językach
    const values = {};
    const locs = {};
    for (const l of langs) {
      values[l] = lits[l][n].value;
      locs[l] = { start: lits[l][n].start, end: lits[l][n].end, quote: lits[l][n].quote };
    }
    out.items.push({ ...meta, part: max > 1 ? n + 1 : 0, values, locs });
  }
}

function lineOf(src, pos) {
  let n = 1;
  for (let i = 0; i < pos && i < src.length; i += 1) if (src.charCodeAt(i) === 10) n += 1;
  return n;
}

/** Wszystkie teksty per język w pliku źródłowym. */
function scanSource(src) {
  const out = { items: [], unparsed: [] };
  const decls = [];
  const declRe = /^(?:export\s+)?(?:async\s+)?function\s+([\w$]+)|^(?:export\s+)?(?:const|let)\s+([\w$]+)|^ {2}(?:(?:private|public|protected|static|async)\s+)*([\w$]+)\s*\([^\n]*\)\s*(?::[^\n]*)?\{\s*$/gm;
  const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'else', 'do', 'try', 'function']);
  for (let m; (m = declRe.exec(src)); ) {
    const name = m[1] || m[2] || m[3];
    if (!KEYWORDS.has(name)) decls.push({ pos: m.index, name });
  }
  const types = [];
  const typeRe = /if \(payload\.type === '([A-Z_]+)'/g;
  for (let m; (m = typeRe.exec(src)); ) types.push({ pos: m.index, name: m[1] });
  const metaAt = (pos) => {
    let fn = '';
    for (const d of decls) { if (d.pos <= pos) fn = d.name; else break; }
    let type = '';
    if (fn === 'buildEmail') for (const t of types) { if (t.pos <= pos) type = t.name; else break; }
    return { fn, type, line: lineOf(src, pos), pos };
  };
  const propBefore = (pos) => {
    const m = /([A-Za-z_$][\w$]*|'[^'\n]*'|"[^"\n]*")\s*:\s*$/.exec(src.slice(Math.max(0, pos - 80), pos));
    return m ? m[1].replace(/^['"]|['"]$/g, '') : '';
  };

  let i = 0;
  while (i < src.length) {
    const n = skipAtom(src, i);
    if (n > i) { i = n; continue; }
    const c = src[i];
    if (c === '{') {
      const obj = parseObject(src, i);
      if (obj && obj.entries.length >= 2 && obj.entries.every((e) => LANGS.includes(e.key)) && new Set(obj.entries.map((e) => e.key)).size === obj.entries.length) {
        const before = out.items.length + out.unparsed.length;
        const meta = { ...metaAt(i), prop: propBefore(i) };
        const spans = {};
        for (const e of obj.entries) spans[e.key] = trimSpan(src, e.vs, e.ve);
        const inner = {};
        let allObjects = true;
        for (const l of Object.keys(spans)) {
          const [s, e] = spans[l];
          const o = src[s] === '{' ? parseObject(src, s) : null;
          if (o && o.end === e && o.entries.length) inner[l] = o;
          else allObjects = false;
        }
        if (allObjects) {
          // B) { pl: { KOD: … }, en: { KOD: … } }
          const codes = [];
          for (const l of Object.keys(inner)) for (const e of inner[l].entries) if (!codes.includes(e.key)) codes.push(e.key);
          for (const code of codes) {
            const exprs = {};
            for (const l of Object.keys(inner)) {
              const e = inner[l].entries.find((x) => x.key === code);
              if (e) exprs[l] = trimSpan(src, e.vs, e.ve);
            }
            if (Object.keys(exprs).length >= 2) buildGroup(src, exprs, { ...meta, prop: code }, out);
          }
        } else {
          buildGroup(src, spans, meta, out); // A)
        }
        if (out.items.length + out.unparsed.length > before) { i = obj.end; continue; }
      }
      i += 1;
      continue;
    }
    if (c === 's' && src.startsWith('switch', i) && !/[\w$]/.test(src[i - 1] || ' ') && /^switch\s*\(/.test(src.slice(i, i + 12))) {
      // C) switch (lang) { case 'en': return …; default: return …; }
      const open = src.indexOf('{', i);
      const end = open < 0 ? -1 : endOfBraces(src, open);
      if (open > 0 && end > 0) {
        const exprs = {};
        let ok = true;
        let pending = [];
        let j = open + 1;
        while (j < end - 1) {
          const nn = skipAtom(src, j);
          if (nn > j && !(src[j] === "'" || src[j] === '"' || src[j] === '`')) { j = nn; continue; }
          const rest = src.slice(j, j + 60);
          let m;
          if ((m = /^case\s+(['"])([a-z]{2})\1\s*:/.exec(rest)) && !/[\w$]/.test(src[j - 1])) { pending.push(m[2]); j += m[0].length; continue; }
          if ((m = /^default\s*:/.exec(rest)) && !/[\w$]/.test(src[j - 1])) { pending.push('*'); j += m[0].length; continue; }
          if ((m = /^return\b/.exec(rest)) && !/[\w$.]/.test(src[j - 1]) && pending.length) {
            let k = j + m[0].length;
            let depth = 0;
            while (k < end - 1) {
              const a = skipAtom(src, k);
              if (a > k) { k = a; continue; }
              const ch = src[k];
              if (ch === '(' || ch === '[' || ch === '{') depth += 1;
              else if (ch === ')' || ch === ']' || ch === '}') { if (depth === 0) break; depth -= 1; }
              else if (ch === ';' && depth === 0) break;
              k += 1;
            }
            const span = trimSpan(src, j + m[0].length, k);
            for (const p of pending) exprs[p] = span;
            pending = [];
            j = k + 1;
            continue;
          }
          if (/\S/.test(src[j]) && pending.length && !/^[\s{}]/.test(src[j])) { ok = false; break; }
          if (nn > j) { j = nn; continue; }
          j += 1;
        }
        if (ok && exprs['*'] && !exprs.pl) { exprs.pl = exprs['*']; }
        delete exprs['*'];
        const langs = Object.keys(exprs).filter((l) => LANGS.includes(l));
        if (ok && langs.length >= 2 && langs.length === Object.keys(exprs).length) {
          const before = out.items.length + out.unparsed.length;
          const ordered = {};
          for (const l of LANGS) if (exprs[l]) ordered[l] = exprs[l];
          buildGroup(src, ordered, { ...metaAt(i), prop: 'switch' }, out);
          if (out.items.length + out.unparsed.length > before) { i = end; continue; }
        }
      }
      i += 6;
      continue;
    }
    i += 1;
  }
  return out;
}

const MAIL_TYPES = {
  CONFIRMATION: { pl: 'Mail: potwierdzenie zgłoszenia', en: 'E-mail: registration confirmation' },
  ACCOMMODATION_CHANGED: { pl: 'Mail: zmiana noclegu', en: 'E-mail: accommodation changed' },
  REGISTRATION_REMINDER: { pl: 'Mail: przypomnienie o niedokończonym zgłoszeniu', en: 'E-mail: reminder about an unfinished registration' },
  WAITLIST_OPEN: { pl: 'Mail: start zapisów (lista oczekujących)', en: 'E-mail: registration has opened (waiting list)' },
  PAYMENT_DUE_SOON: { pl: 'Mail: przypomnienie o racie / zaległa wpłata', en: 'E-mail: payment reminder / overdue payment' },
  PAYMENT_RECEIVED: { pl: 'Mail: otrzymaliśmy wpłatę', en: 'E-mail: payment received' },
  PAYMENT_REFUNDED: { pl: 'Mail: zwrot wpłaty', en: 'E-mail: payment refunded' },
};
const MAIL_FUNCS = {
  signature: { pl: 'Mail: podpis', en: 'E-mail: signature' },
  greetingLine: { pl: 'Mail: powitanie', en: 'E-mail: greeting' },
  addonMailLines: { pl: 'Mail: wiersz „Dodatki”', en: 'E-mail: "Extras" line' },
  declarationMailLines: { pl: 'Mail: deklaracja udziału', en: 'E-mail: accompanying-event declaration' },
  accommodationLines: { pl: 'Mail: wiersze o noclegu', en: 'E-mail: accommodation lines' },
  paymentLines: { pl: 'Mail: jak zapłacić', en: 'E-mail: how to pay' },
  scheduleLines: { pl: 'Mail: harmonogram wpłat', en: 'E-mail: payment schedule' },
  buttonMail: { pl: 'Mail: przycisk i link zapasowy', en: 'E-mail: button and fallback link' },
};
const SHARED_FILES = {
  paymentPlan: { pl: 'Nazwy rat (harmonogram wpłat)', en: 'Instalment names (payment schedule)' },
  diets: { pl: 'Diety', en: 'Diets' },
  addons: { pl: 'Dodatki z limitem (dostawka, łóżeczko) i komunikaty', en: 'Limited extras (extra bed, travel cot) and messages' },
  pricing: { pl: 'Komunikaty o pokojach', en: 'Room availability messages' },
  declarations: { pl: 'Deklaracja udziału — gotowa treść (ewangelizacja po United In Mission)', en: 'Declaration preset (outreach after United In Mission)' },
  card: { pl: 'Karta Uczestnika — gotowe treści', en: 'Participant Card — preset texts' },
  landing: { pl: 'Strona wydarzenia — słowniki', en: 'Event landing page — dictionaries' },
  liveScreen: { pl: 'Ekran na żywo', en: 'Live screen' },
  capacity: { pl: 'Komplet miejsc — maile listy oczekujących i komunikat o braku miejsc', en: 'Fully booked — waiting-list e-mails and the "no places left" message' },
  guestGroups: { pl: 'Grupy gości', en: 'Guest groups' },
  linkPreview: { pl: 'Podgląd linku', en: 'Link preview' },
};

/** Pozycje z jednego pliku .ts; identyczne teksty (we wszystkich językach) łączone w jedną pozycję z licznikiem. */
function sourceItems(root, relFile, kind) {
  const abs = path.join(root, relFile);
  if (!fs.existsSync(abs)) return { items: [], unparsed: [], groups: {} };
  const src = fs.readFileSync(abs, 'utf8');
  const scan = scanSource(src);
  const base = path.basename(relFile).replace(/\.tsx?$/, '');
  const counters = {};
  const groups = {};
  const byValues = new Map();
  const items = [];
  const label = (m) => (kind === 'mail' ? (m.type || m.fn || 'inne') : base);
  for (const raw of scan.items) {
    const scope = label(raw);
    const sig = `${scope}\u0000${LANGS.map((l) => raw.values[l] ?? '\u0001').join('\u0000')}`;
    const dup = kind === 'mail' ? byValues.get(sig.slice(sig.indexOf('\u0000'))) : byValues.get(sig);
    if (dup) {
      dup.occ += 1;
      dup.locs.push(raw.locs);
      dup.lines.push(raw.line);
      continue;
    }
    counters[scope] = (counters[scope] || 0) + 1;
    const group = `${kind}:${scope}`;
    if (!groups[group]) {
      const g = kind === 'mail' ? (MAIL_TYPES[scope] || MAIL_FUNCS[scope]) : SHARED_FILES[scope];
      groups[group] = {
        pl: g ? g.pl : (kind === 'mail' ? `Mail: ${scope}` : `Słownik: ${scope}`),
        en: g ? g.en : (kind === 'mail' ? `E-mail: ${scope}` : `Dictionary: ${scope}`),
        order: (kind === 'mail' ? 1000 : 2000) + Object.keys(groups).length, known: !!g,
      };
    }
    const hint = [raw.fn && raw.fn !== 'buildEmail' ? raw.fn : '', raw.prop && raw.prop !== 'switch' ? raw.prop : '', raw.part ? `#${raw.part}` : ''].filter(Boolean).join(' › ');
    const it = { id: `${kind}:${scope}:${counters[scope]}`, kind, group, file: relFile, line: raw.line, hint, values: raw.values, occ: 1, locs: [raw.locs], lines: [raw.line] };
    items.push(it);
    if (kind === 'mail') byValues.set(sig.slice(sig.indexOf('\u0000')), it); else byValues.set(sig, it);
  }
  const unparsed = scan.unparsed.map((u) => ({ file: relFile, line: u.line, where: label(u), hint: [u.fn, u.prop].filter(Boolean).join(' › '), reason: u.reason, exprs: u.exprs }));
  return { items, unparsed, groups, src };
}

function sharedFiles(root) {
  const dir = path.join(root, 'shared/src');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts') && !f.endsWith('.d.ts') && f !== 'translations.ts').sort().map((f) => `shared/src/${f}`);
}

function readAttention(root) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(root, ATTENTION_FILE), 'utf8'));
    const out = {};
    for (const l of LANGS) {
      const list = Array.isArray(raw[l]) ? raw[l] : [];
      out[l] = list.filter((x) => x && typeof x.id === 'string').map((x) => ({ id: x.id, note: String(x.note ?? '').slice(0, 600) }));
    }
    return out;
  } catch { return {}; }
}

/**
 * Buduje katalog. `withLocs: true` zostawia położenia napisów w plikach (dla skryptu nanoszącego poprawki).
 * Niczego nie zapisuje.
 */
function buildCatalog(root, opts = {}) {
  const loc = localeItems(root);
  const groups = { ...loc.groups };
  const items = [...loc.items];
  const unparsed = [];
  const sources = [[MAIL_FILE, 'mail'], ...sharedFiles(root).map((f) => [f, 'shared'])];
  for (const [file, kind] of sources) {
    const r = sourceItems(root, file, kind);
    Object.assign(groups, r.groups);
    unparsed.push(...r.unparsed);
    for (const it of r.items) {
      if (!opts.withLocs) { delete it.locs; }
      items.push(it);
    }
  }
  const stats = { total: items.length, locale: loc.items.length, mail: items.filter((i) => i.kind === 'mail').length, shared: items.filter((i) => i.kind === 'shared').length, unparsed: unparsed.length, localeKeys: loc.counts, perLang: {} };
  for (const l of LANGS) stats.perLang[l] = { locale: 0, mail: 0, shared: 0 };
  for (const it of items) for (const l of LANGS) if (typeof it.values[l] === 'string') stats.perLang[l][it.kind] += 1;
  const hash = sha(JSON.stringify(items.map((i) => [i.id, i.values]))).slice(0, 16);
  return { version: 1, hash, langs: LANGS, groups, items, unparsed, attention: readAttention(root), stats };
}

/** Katalog repo, w którym leży ten skrypt (deploy/..). */
const defaultRoot = () => path.resolve(__dirname, '..');

// ── zmienne (kopia reguły z shared/src/translations.ts — test pilnuje zgodności) ─────────────

function extractVars(text) {
  const out = [];
  const s = String(text ?? '');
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
const sameVars = (a, b) => JSON.stringify(extractVars(a)) === JSON.stringify(extractVars(b));

module.exports = { LANGS, MAIL_FILE, ATTENTION_FILE, LOCALE_GROUPS, buildCatalog, scanSource, sourceItems, sharedFiles, flattenLocale, encodeLiteral, extractVars, sameVars, defaultRoot, endOfBraces };
