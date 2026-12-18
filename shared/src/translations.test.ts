import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  TR_LANGS, TR_MAX_TEXT, isTrKeyFormat, isTrPhraseId, trClaudeCommand, trCleanText, trConflictKey, trConflicts, trDiff, trEditable,
  trFixesPl, trIsButton, trItemsForLang, trLengthWarning, trMailSubject, trParseAttention, trProgress, trProposalState, trRoundState,
  trSameVars, trValidateProposal, trVars, trVisualWidth,
  type TrCatalog, type TrCatalogItem,
} from './translations.ts';

const loc = (key: string, values: TrCatalogItem['values']): TrCatalogItem => ({ id: `locale:${key}`, kind: 'locale', group: `locale:${key.split('.')[0]}`, key, values });
const mail = (id: string, values: TrCatalogItem['values']): TrCatalogItem => ({ id, kind: 'mail', group: 'mail:X', file: 'api/src/notifications/notifications.service.ts', line: 1, values });

test('zmienne: {{…}} i ${…} (także zagnieżdżone szablony), bez powtórzeń, odstępy bez znaczenia', () => {
  assert.deepEqual(trVars('Krok {{n}} z {{ total }} — {{n}}'), ['{{n}}', '{{total}}']);
  assert.deepEqual(trVars('Kwota: ${amount}. ${f(d.paid)} z ${f(d.total)}'), ['${amount}', '${f(d.paid)}', '${f(d.total)}']);
  assert.deepEqual(trVars("Only ${n} ${n === 1 ? 'room' : 'rooms'} left"), ['${n === 1 ? \'room\' : \'rooms\'}', '${n}']);
  assert.deepEqual(trVars('Przelew: ${d.recipient ? `${String(d.recipient)}, ` : \'\'}konto'), ['${d.recipient ? `${String(d.recipient)}, ` : \'\'}']);
  assert.deepEqual(trVars('bez zmiennych { } $ {'), []);
  assert.equal(trSameVars('第{{n}}步，共{{total}}步', 'Step {{n}} of {{total}}'), true);
  assert.equal(trSameVars('第{{n}}步', 'Step {{n}} of {{total}}'), false);
});

test('walidacja propozycji: zestaw zmiennych = wzorzec EN (locale) albo obecny tekst języka (maile / słowniki)', () => {
  const it = loc('nav.step', { pl: 'Krok {{n}} z {{total}}', en: 'Step {{n}} of {{total}}', zh: '第 {{n}} 步，共 {{total}} 步' });
  assert.equal(trValidateProposal(it, 'zh', '第{{n}}步，共{{total}}步').ok, true);
  const bad = trValidateProposal(it, 'zh', '第{{n}}步');
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'VARS');
  assert.deepEqual(bad.missing, ['{{total}}']);
  const extra = trValidateProposal(it, 'zh', '第{{n}}步，共{{total}}步 {{x}}');
  assert.deepEqual(extra.extra, ['{{x}}']);
  assert.equal(trValidateProposal(it, 'zh', '第 {{n}} 步，共 {{total}} 步').code, 'SAME');
  assert.equal(trValidateProposal(it, 'zh', '   ').code, 'EMPTY');
  assert.equal(trValidateProposal(it, 'zh', 'x'.repeat(TR_MAX_TEXT + 1)).code, 'TOO_LONG');
  assert.equal(trValidateProposal(it, 'zh', 'a\u0000b {{n}} {{total}}').code, 'CONTROL');
  // obecne tłumaczenie ma (zastany) inny zestaw niż EN — wolno go zachować
  const odd = loc('x.y', { en: 'Pay {{amount}}', it: 'Paga' });
  assert.equal(trValidateProposal(odd, 'it', 'Paga ora').ok, true);
  assert.equal(trValidateProposal(odd, 'it', 'Paga {{amount}}').ok, true);
  assert.equal(trValidateProposal(odd, 'it', 'Paga {{x}}').ok, false);
  // mail: EN ma własne `${…}` (liczba mnoga) — liczy się zestaw z tekstu chińskiego
  const m = mail('mail:X:1', { pl: 'Zostało ${n} pokoi', en: "Only ${n} ${n === 1 ? 'room' : 'rooms'} left", zh: '仅剩${n}间' });
  assert.equal(trValidateProposal(m, 'zh', '只剩${n}间').ok, true);
  assert.equal(trValidateProposal(m, 'zh', '只剩几间').code, 'VARS');
  assert.equal(trValidateProposal(m, 'zh', "只剩${n}间 ${n === 1 ? 'room' : 'rooms'}").code, 'VARS');
  assert.equal(trEditable(m, 'it'), 'NO_LANG'); // włoskiego w mailach nie ma
  assert.equal(trValidateProposal(m, 'it', 'Ciao').code, 'NO_LANG');
  assert.equal(trEditable({ ...it, readonly: 'list' }, 'zh'), 'READONLY');
  // klucz, którego w języku jeszcze nie ma, a jest w EN — można zaproponować
  assert.equal(trValidateProposal(loc('a.b', { en: 'Hello {{name}}' }), 'ko', '{{name}}님').ok, true);
});

test('status propozycji względem bieżącej wartości frazy: nieaktualna, wdrożona, odrzucona', () => {
  const row = { base: 'stare', proposal: 'nowe', status: 'DRAFT' };
  assert.equal(trProposalState(row, 'stare'), 'DRAFT');
  assert.equal(trProposalState({ ...row, status: 'SUBMITTED' }, 'stare'), 'SUBMITTED');
  assert.equal(trProposalState({ ...row, status: 'SUBMITTED' }, 'nowe'), 'DEPLOYED'); // automatyczne „wdrożone”
  assert.equal(trProposalState({ ...row, status: 'SUBMITTED' }, 'inne'), 'STALE'); // fraza zmieniona w repo po szkicu
  assert.equal(trProposalState({ ...row, status: 'DRAFT' }, 'inne'), 'STALE');
  assert.equal(trProposalState({ ...row, status: 'REJECTED' }, 'nowe'), 'REJECTED');
  assert.equal(trProposalState({ ...row, status: 'DEPLOYED' }, 'jeszcze inne'), 'DEPLOYED');
  assert.equal(trProposalState({ ...row, status: 'STALE' }, 'stare'), 'STALE');
  // sam komentarz / „OK, bez zmian” nie staje się nieaktualny ani wdrożony
  assert.equal(trProposalState({ base: 'stare', proposal: '', status: 'SUBMITTED' }, 'inne'), 'SUBMITTED');
  assert.equal(trProposalState({ base: 'stare', proposal: '', status: 'DRAFT' }, 'stare'), 'DRAFT');
  assert.equal(trProposalState({ base: 'x', proposal: 'y', status: 'dziwny' }, 'x'), 'DRAFT');
});

test('status tury: wdrożona, gdy wszystkie propozycje są wdrożone / odrzucone', () => {
  assert.equal(trRoundState([]), 'WAITING'); // same komentarze — czeka na ręczne oznaczenie
  assert.equal(trRoundState(['SUBMITTED', 'DEPLOYED']), 'WAITING');
  assert.equal(trRoundState(['DEPLOYED', 'DEPLOYED']), 'DEPLOYED');
  assert.equal(trRoundState(['DEPLOYED', 'REJECTED', 'STALE']), 'DEPLOYED');
  assert.equal(trRoundState(['REJECTED']), 'DEPLOYED');
  assert.equal(trRoundState(['STALE', 'STALE']), 'WAITING'); // nic nie rozstrzygnięto — do decyzji człowieka
});

test('konflikt: dwóch tłumaczy tego samego języka, różne teksty tej samej frazy', () => {
  const rows = [
    { inviteId: 'a', phraseId: 'locale:x', lang: 'it', proposal: 'Uno', status: 'SUBMITTED' },
    { inviteId: 'b', phraseId: 'locale:x', lang: 'it', proposal: 'Due', status: 'DRAFT' },
    { inviteId: 'a', phraseId: 'locale:y', lang: 'it', proposal: 'Tak samo', status: 'SUBMITTED' },
    { inviteId: 'b', phraseId: 'locale:y', lang: 'it', proposal: 'Tak samo', status: 'SUBMITTED' },
    { inviteId: 'a', phraseId: 'locale:z', lang: 'it', proposal: 'Uno', status: 'SUBMITTED' },
    { inviteId: 'c', phraseId: 'locale:z', lang: 'ko', proposal: '하나', status: 'SUBMITTED' },
    { inviteId: 'a', phraseId: 'locale:w', lang: 'it', proposal: 'Uno', status: 'SUBMITTED' },
    { inviteId: 'b', phraseId: 'locale:w', lang: 'it', proposal: 'Due', status: 'REJECTED' },
    { inviteId: 'a', phraseId: 'locale:v', lang: 'it', proposal: 'Uno', status: 'SUBMITTED' },
    { inviteId: 'a', phraseId: 'locale:v', lang: 'it', proposal: 'Uno bis', status: 'DRAFT' }, // ten sam tłumacz, kolejna tura
  ];
  const c = trConflicts(rows);
  assert.deepEqual([...c], [trConflictKey('it', 'locale:x')]);
});

test('ostrzeżenie o długości przycisku, szerokość znaków CJK, różnica było → będzie', () => {
  const btn = loc('summary.submit', { en: 'Send', pl: 'Wyślij' });
  assert.equal(trIsButton(btn), true);
  assert.equal(trIsButton(loc('summary.submit_error', { en: 'Could not send' })), false);
  assert.equal(trIsButton(loc('summary.title', { en: 'Summary' })), false);
  assert.equal(trLengthWarning(btn, 'Invia'), null);
  assert.ok(trLengthWarning(btn, 'Invia adesso la tua richiesta'));
  assert.equal(trLengthWarning(loc('summary.title', { en: 'Hi' }), 'Bardzo długi tytuł strony podsumowania'), null);
  assert.equal(trVisualWidth('报名'), 4);
  assert.equal(trVisualWidth('abc'), 3);
  assert.equal(trVisualWidth('신청'), 4);
  assert.deepEqual(trDiff('邀请嘉宾', '邀请亲友'), { prefix: '邀请', removed: '嘉宾', added: '亲友', suffix: '' });
  assert.deepEqual(trDiff('abc', 'abc'), { prefix: 'abc', removed: '', added: '', suffix: '' });
  assert.deepEqual(trDiff('a😀c', 'a😎c'), { prefix: 'a', removed: '😀', added: '😎', suffix: 'c' });
  assert.deepEqual(trDiff('', 'x'), { prefix: '', removed: '', added: 'x', suffix: '' });
});

test('postęp tłumacza, polecenie dla Claude, temat maila, formaty kluczy i czyszczenie tekstu', () => {
  const items = [loc('a.one', { en: '1', zh: '一' }), loc('a.two', { en: '2', zh: '二' }), { ...loc('desk.x', { en: 'd', zh: 'd' }), staff: ['ko', 'zh'] }, loc('pl.only', { pl: 'tylko' })];
  assert.deepEqual(trItemsForLang({ items }, 'zh').map((i) => i.id), ['locale:a.one', 'locale:a.two', 'locale:desk.x']);
  const p = trProgress(trItemsForLang({ items }, 'zh'), 'zh', [
    { phraseId: 'locale:a.one', proposal: '壹', comment: '', reviewed: false, status: 'DRAFT' },
    { phraseId: 'locale:a.two', proposal: '', comment: '', reviewed: true, status: 'DRAFT' },
    { phraseId: 'locale:desk.x', proposal: '', comment: 'uwaga', reviewed: false, status: 'DRAFT' },
  ]);
  assert.deepEqual(p, { total: 2, reviewed: 2, fixes: 1, comments: 1 });
  assert.equal(trFixesPl(1), '1 poprawka');
  assert.equal(trFixesPl(3), '3 poprawki');
  assert.equal(trFixesPl(12), '12 poprawek');
  assert.equal(trFixesPl(37), '37 poprawek');
  const cmd = trClaudeCommand({ roundId: 'rnd1', no: 2, lang: 'it', author: 'Anna', fixes: 37, comments: 0, notes: 2, exportUrl: 'https://api.example/translations/export/rnd1?k=KEY' });
  assert.match(cmd, /^Wdróż poprawki tłumaczeń: tura rnd1 \(nr 2, IT, 37 poprawek, 2 uwagi ogólne, tłumacz: Anna\)\.\nEksport: https:\/\/api\.example\/translations\/export\/rnd1\?k=KEY\n/);
  assert.match(trClaudeCommand({ roundId: 'r', no: 1, lang: 'zh', fixes: 1, comments: 3, notes: 0 }), /ZH, 1 poprawka, 3 komentarze\)\.\nEksport: plik JSON w załączniku/);
  assert.equal(trMailSubject('it', 14), 'Tłumaczenia: włoski — tura gotowa do wdrożenia (14 poprawek)');
  assert.equal(isTrKeyFormat('A'.repeat(32)), true);
  assert.equal(isTrKeyFormat('A'.repeat(31)), false);
  assert.equal(isTrKeyFormat(`${'A'.repeat(31)}/`), false);
  assert.equal(isTrPhraseId('locale:summary.title'), true);
  assert.equal(isTrPhraseId('mail:CONFIRMATION:3'), true);
  assert.equal(isTrPhraseId('shared:addons:2'), true);
  assert.equal(isTrPhraseId('locale:<script>'), false);
  assert.equal(isTrPhraseId('inne:1'), false);
  assert.equal(trCleanText('a\r\nb\u0007c', 10), 'a\nbc');
  assert.equal(trCleanText('abcdef', 3), 'abc');
  assert.equal(trCleanText(42, 3), '');
  assert.deepEqual(trParseAttention('locale:a.b | sprawdź\n\nzłe id\nlocale:a.b | powtórka\nmail:X:1'), [{ id: 'locale:a.b', note: 'sprawdź' }, { id: 'mail:X:1', note: '' }]);
});

// ── generator katalogu i skrypt nanoszący (pliki repo) ───────────────────────────────────────

function findRepo(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const roots = [
    process.env.ICPE_REPO,
    join(here, '..', '..'),
    process.env.HOME ? join(process.env.HOME, 'mnt', 'ICPEMission.pl registration funnel') : undefined,
    '/Users/jacekdudzic/Documents/Claude/Projects/ICPEMission.pl registration funnel',
  ].filter((x): x is string => !!x);
  for (const r of roots) if (existsSync(join(r, 'deploy', 'translation-catalog.cjs')) && existsSync(join(r, 'app', 'src', 'locales', 'en.json'))) return r;
  return null;
}
const REPO_MSG = 'Nie znaleziono repo (deploy/translation-catalog.cjs) — uruchom test z ICPE_REPO=<katalog repo>.';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const lib = (repo: string): any => createRequire(import.meta.url)(join(repo, 'deploy', 'translation-catalog.cjs'));

function flatten(o: Record<string, unknown>, p = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  for (const [k, v] of Object.entries(o)) {
    const key = p ? `${p}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v as Record<string, unknown>, key, out);
    else out[key] = v;
  }
  return out;
}

test('generator katalogu: nie wywraca się, liczba pozycji locale = liczbie kluczy, id unikalne, grupy opisane', () => {
  const repo = findRepo();
  assert.ok(repo, REPO_MSG);
  const cat = lib(repo).buildCatalog(repo) as TrCatalog & { stats: { localeKeys: Record<string, number>; perLang: Record<string, Record<string, number>> } };
  const keys = new Set<string>();
  for (const l of TR_LANGS) {
    const flat = flatten(JSON.parse(readFileSync(join(repo, 'app/src/locales', `${l}.json`), 'utf8')));
    for (const k of Object.keys(flat)) keys.add(k);
    // każdy język: tyle pozycji locale z wartością, ile kluczy ma jego plik
    assert.equal(cat.items.filter((i) => i.kind === 'locale' && typeof i.values[l] === 'string').length, Object.keys(flat).length, `locale ${l}`);
    assert.equal(cat.stats.localeKeys[l], Object.keys(flat).length);
    for (const [k, v] of Object.entries(flat)) {
      const it = cat.items.find((i) => i.id === `locale:${k}`);
      assert.ok(it, `brak locale:${k}`);
      if (typeof v === 'string') assert.equal(it.values[l], v);
    }
  }
  assert.equal(cat.items.filter((i) => i.kind === 'locale').length, keys.size);
  assert.equal(cat.stats.locale, keys.size);
  assert.equal(new Set(cat.items.map((i) => i.id)).size, cat.items.length, 'identyfikatory muszą być unikalne');
  assert.ok(cat.items.every((i) => isTrPhraseId(i.id)), 'każde id ma poprawny format');
  // każda sekcja pliku locale ma opis PL / EN (nowy prefiks klucza = dopisz go do LOCALE_GROUPS w deploy/translation-catalog.cjs)
  const unknown = Object.entries(cat.groups).filter(([k, g]) => k.startsWith('locale:') && !g.known).map(([k]) => k);
  assert.deepEqual(unknown, [], 'sekcje locale bez opisu w LOCALE_GROUPS');
  for (const it of cat.items) assert.ok(cat.groups[it.group], `brak grupy ${it.group}`);
  // maile i słowniki: są, mają plik i wiersz; maile także po włosku; lista niesparsowanych to lista
  assert.ok(cat.stats.mail >= 40, `za mało pozycji maili: ${cat.stats.mail}`);
  assert.ok(cat.stats.shared >= 15, `za mało pozycji słowników: ${cat.stats.shared}`);
  assert.ok(Array.isArray(cat.unparsed));
  assert.equal(cat.stats.unparsed, cat.unparsed.length);
  for (const it of cat.items.filter((i) => i.kind !== 'locale')) {
    assert.ok(it.file && it.line && it.line > 0, it.id);
    assert.ok(Object.keys(it.values).length >= 2, it.id);
    for (const v of Object.values(it.values)) assert.ok(typeof v === 'string' && v.length > 0, it.id);
  }
  // od 18.12.2026 maile gościa mają też wersję włoską (pakiet językowy) — każda pozycja maila ma `it`
  assert.ok(cat.items.filter((i) => i.kind === 'mail').every((i) => typeof i.values.it === 'string' && i.values.it.length > 0));
  assert.ok(cat.items.some((i) => i.kind === 'mail' && i.id.startsWith('mail:CONFIRMATION:')));
  assert.ok(cat.items.some((i) => i.kind === 'shared' && i.values.zh === '定金'), 'nazwy rat (planLabel) w katalogu');
  assert.ok(cat.items.some((i) => i.kind === 'shared' && i.values.pl === 'Bez mleka'), 'diety w katalogu');
  // ekrany obsługi: recepcja poza zakresem dla KO / ZH, menu panelu dla wszystkich
  assert.deepEqual(cat.items.find((i) => i.id === 'locale:admin.settings')?.staff, ['pl', 'en', 'it', 'ko', 'zh']);
  assert.ok(cat.items.filter((i) => i.id.startsWith('locale:desk.')).every((i) => JSON.stringify(i.staff) === '["ko","zh"]'));
  // ta sama reguła zmiennych w skrypcie (cjs) i w logice wspólnej (ts) — na wszystkich wartościach katalogu
  const L = lib(repo);
  for (const it of cat.items) for (const v of Object.values(it.values)) assert.deepEqual(L.extractVars(v), trVars(v), it.id);
  // obecne teksty maili / słowników przechodzą własną walidację zmiennych (każdy język względem siebie)
  // i wszystkie tłumaczenia locale mają zestaw zmiennych wzorca EN
  for (const it of cat.items.filter((i) => i.kind === 'locale' && typeof i.values.en === 'string')) {
    for (const l of TR_LANGS) if (typeof it.values[l] === 'string') assert.ok(trSameVars(it.values[l], it.values.en), `${it.id} [${l}]: zmienne inne niż w EN`);
  }
  // lista „do szczególnej uwagi” dla ZH: 15 miejsc z audytu, wszystkie istnieją w katalogu
  const zh = cat.attention.zh ?? [];
  assert.equal(zh.length, 15);
  for (const a of zh) assert.ok(cat.items.some((i) => i.id === a.id && typeof i.values.zh === 'string'), `uwaga do nieistniejącej frazy ${a.id}`);
});

test('analizator źródeł: obiekt per język, słownik kodów, switch, tablice, operator warunkowy, mapy kodów języka', () => {
  const repo = findRepo();
  assert.ok(repo, REPO_MSG);
  const { scanSource, encodeLiteral } = lib(repo);
  const src = [
    "const A = L(lang, { pl: `Kwota: ${amount}.`, en: `Amount: ${amount}.`, ko: `금액: ${amount}.`, zh: `金额：${amount}。` });",
    "const OG = { pl: 'pl_PL', en: 'en_GB' }; // mapa kodów — nie tekst",
    "type T = { pl: string; en: string };",
    "const B = { pl: { SOLD: `Brak „${name}”`, LEFT: 'Zostało' }, en: { SOLD: `No “${name}”`, LEFT: 'Left' } };",
    "function sig(lang) { switch (lang) { case 'en': return ['God bless,', 'ICPE']; case 'zh': return ['愿天主祝福您！', 'ICPE 波兰']; default: return ['Szczęść Boże,', 'ICPE Polska']; } }",
    "const C = L(lang, { pl: ['Raz', 'Dwa'], en: ['One'] });",
    "const D = L(lang, { pl: n ? `${n},` : 'Dzień dobry,', en: n ? `${n},` : 'Hello,' });",
    "const re = /\\{ pl: 'x', en: 'y' \\}/; // w wyrażeniu regularnym i w komentarzu { pl: 'a', en: 'b' } nic nie ma",
    "const E = { pl: 'It\\'s „x”', en: \"He said \\\"x\\\"\" };",
  ].join('\n');
  const r = scanSource(src);
  const vals = r.items.map((i: { values: Record<string, string> }) => i.values);
  assert.deepEqual(vals[0], { pl: 'Kwota: ${amount}.', en: 'Amount: ${amount}.', ko: '금액: ${amount}.', zh: '金额：${amount}。' });
  assert.deepEqual(vals[1], { pl: 'Brak „${name}”', en: 'No “${name}”' });
  assert.deepEqual(vals[2], { pl: 'Zostało', en: 'Left' });
  assert.deepEqual(vals[3], { pl: 'Szczęść Boże,', en: 'God bless,', zh: '愿天主祝福您！' });
  assert.deepEqual(vals[4], { pl: 'ICPE Polska', en: 'ICPE', zh: 'ICPE 波兰' });
  assert.deepEqual(vals[5], { pl: 'Dzień dobry,', en: 'Hello,' }); // `${n},` bez liter we wszystkich językach — pominięte
  assert.deepEqual(vals[6], { pl: "It's „x”", en: 'He said "x"' });
  assert.equal(r.items.length, 7);
  assert.equal(r.unparsed.length, 1); // C: różna liczba napisów
  assert.match(r.unparsed[0].reason, /różna liczba/);
  // zapis z powrotem do kodu: ucieczki, szablony z nietkniętymi ${…}
  assert.equal(encodeLiteral("It's", "'"), "'It\\'s'");
  assert.equal(encodeLiteral('a`b ${x ? `y` : 1} \\', '`'), '`a\\`b ${x ? `y` : 1} \\\\`');
  assert.equal(encodeLiteral('wiersz\nnowy', "'"), "'wiersz\\nnowy'");
});

test('apply-translation-fixes: tryb próbny niczego nie zapisuje; naniesienie na kopii repo (locale + mail + shared z lustrem)', async () => {
  const repo = findRepo();
  assert.ok(repo, REPO_MSG);
  const { applyFixes, formatReport, findJsonStringSpan } = await import(pathToFileURL(join(repo, 'deploy', 'apply-translation-fixes.mjs')).href);
  assert.deepEqual(findJsonStringSpan('{"a":{"b":"x","c":["y"]},"d":"z"}', ['d']), { start: 29, end: 32 });
  // kopia potrzebnych plików
  const tmp = mkdtempSync(join(tmpdir(), 'icpe-trfix-'));
  for (const rel of ['app/src/locales', 'shared/src', 'api/src/_shared', 'api/src/notifications']) {
    mkdirSync(join(tmp, rel), { recursive: true });
    for (const f of readdirSync(join(repo, rel))) if (/\.(json|ts)$/.test(f) && !f.endsWith('.test.ts')) cpSync(join(repo, rel, f), join(tmp, rel, f));
  }
  const cat = lib(repo).buildCatalog(tmp);
  const item = (pred: (i: TrCatalogItem) => boolean): TrCatalogItem => { const it = cat.items.find(pred); assert.ok(it); return it; };
  const locIt = item((i) => i.id === 'locale:nav.step');
  const mailIt = item((i) => i.kind === 'mail' && typeof i.values.zh === 'string' && i.values.zh.includes('${title}') && (i.occ ?? 1) === 1);
  const multi = item((i) => i.kind === 'mail' && (i.occ ?? 1) > 1 && typeof i.values.ko === 'string');
  const shIt = item((i) => i.kind === 'shared' && i.file === 'shared/src/addons.ts' && typeof i.values.it === 'string' && i.values.it.includes('${name}'));
  const dict = item((i) => i.kind === 'shared' && i.file === 'shared/src/paymentPlan.ts' && i.values.it === 'Acconto');
  const E = (it: TrCatalogItem, lang: string, to: string, extra: Record<string, unknown> = {}) => ({ id: it.id, jezyk: lang, bylo: it.values[lang as 'pl'], ma_byc: to, komentarz: '', autor: 'Test', status: 'SUBMITTED', plik: it.file, wiersz: it.line, ...extra });
  const exp = {
    format: 'icpe-translation-fixes', wersja: 1, katalog: cat.hash,
    tura: { id: 'rnd-test', nr: 1, jezyk: 'zh', autor: 'Test', zgloszona: '2026-12-18T10:00:00.000Z', status: 'WAITING' },
    poprawki: [
      E(locIt, 'zh', `${locIt.values.zh}（测试 "x"）`),
      E(mailIt, 'zh', `${mailIt.values.zh}【测试】`),
      E(multi, 'ko', `${multi.values.ko} (테스트)`),
      E(shIt, 'it', `${shIt.values.it} (prova d'uso)`),
      E(dict, 'it', 'Caparra'),
      E(locIt, 'it', 'Passo {{n}}'), // brak {{total}}
      { ...E(locIt, 'ko', '단계 {{n}} / {{total}}'), bylo: 'coś innego niż w repo' },
      E(mailIt, 'ko', 'zgubiona zmienna'), // brak ${title}
      { id: 'locale:nie.ma.takiego', jezyk: 'zh', bylo: 'a', ma_byc: 'b', komentarz: '', autor: 'Test', status: 'SUBMITTED' },
      { id: 'locale:summary.title', jezyk: 'zh', bylo: 'x', ma_byc: null, komentarz: 'Sam komentarz', autor: 'Test', status: 'SUBMITTED' },
    ],
    uwagi_ogolne: ['Uwaga ogólna tłumacza'], pominiete: [],
  };
  const snapshot = (rel: string) => readFileSync(join(tmp, rel), 'utf8');
  const files = ['app/src/locales/zh.json', 'api/src/notifications/notifications.service.ts', 'shared/src/addons.ts', 'api/src/_shared/addons.ts', 'shared/src/paymentPlan.ts', 'api/src/_shared/paymentPlan.ts'];
  const before = Object.fromEntries(files.map((f) => [f, snapshot(f)]));

  const dry = applyFixes(exp, { root: tmp, dryRun: true });
  assert.equal(dry.applied.length, 5, formatReport(dry));
  assert.equal(dry.skipped.length, 4);
  assert.equal(dry.comments.length, 1);
  for (const f of files) assert.equal(snapshot(f), before[f], `tryb próbny zmienił ${f}`);
  assert.match(dry.skipped[0].reason, /zmienne \{\{…\}\} niezgodne/);
  assert.match(dry.skipped[1].reason, /różni się od „bylo”/);
  assert.match(dry.skipped[2].reason, /znaczniki \$\{…\} niezgodne/);
  assert.match(dry.skipped[3].reason, /nie istnieje/);
  assert.match(formatReport(dry), /TRYB PRÓBNY/);

  const real = applyFixes(exp, { root: tmp });
  assert.equal(real.applied.length, 5, formatReport(real));
  // locale: zmienił się dokładnie jeden wiersz, wartość z cudzysłowem poprawnie zapisana
  const zhA = before['app/src/locales/zh.json'].split('\n');
  const zhB = snapshot('app/src/locales/zh.json').split('\n');
  assert.equal(zhA.length, zhB.length);
  assert.equal(zhA.filter((l, n) => l !== zhB[n]).length, 1);
  assert.equal(JSON.parse(snapshot('app/src/locales/zh.json')).nav.step, `${locIt.values.zh}（测试 "x"）`);
  // katalog po naniesieniu widzi nowe teksty; liczba pozycji bez zmian
  const cat2 = lib(repo).buildCatalog(tmp);
  assert.equal(cat2.items.length, cat.items.length);
  assert.ok(cat2.items.some((i: TrCatalogItem) => i.values.zh === `${mailIt.values.zh}【测试】`));
  const multi2 = cat2.items.find((i: TrCatalogItem) => i.values.ko === `${multi.values.ko} (테스트)`);
  assert.equal(multi2?.occ, multi.occ, 'wszystkie wystąpienia powtarzanego tekstu zmienione razem');
  assert.ok(cat2.items.some((i: TrCatalogItem) => i.values.it === `${shIt.values.it} (prova d'uso)`));
  assert.ok(cat2.items.some((i: TrCatalogItem) => i.values.it === 'Caparra' && i.values.zh === '定金'));
  // lustro api/src/_shared identyczne ze źródłem
  assert.equal(snapshot('api/src/_shared/addons.ts'), snapshot('shared/src/addons.ts'));
  assert.equal(snapshot('api/src/_shared/paymentPlan.ts'), snapshot('shared/src/paymentPlan.ts'));
  // inne języki nietknięte
  assert.equal(snapshot('shared/src/paymentPlan.ts').includes("zh: '定金'"), true);
  // drugi przebieg: wszystko już w repo
  const again = applyFixes(exp, { root: tmp });
  assert.equal(again.applied.length, 0, formatReport(again));
  assert.equal(again.already.length, 5);
  // zły plik
  assert.throws(() => applyFixes({ format: 'x' }, { root: tmp }), /nie jest eksport/);
  writeFileSync(join(tmp, 'done.txt'), 'ok');
});
