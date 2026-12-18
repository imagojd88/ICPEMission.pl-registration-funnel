import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { dateRangeText, dateLocaleOf } from './dateRange.ts';
import {
  MAIL_LANGS, cleanMailLang, eventDefaultMailLang, guestInviteLang, invitationMailLang, mailLangOf, pickMailText, withLangParam,
} from './mailLang.ts';
import { API_ERROR_CODES, apiErrorKey, apiErrorText, cleanApiErrorParams, withApiErrorCode } from './apiErrors.ts';
import { emptyLegalLinks, isLegalUrl, normalizeLegalLinks, pickLegalUrl } from './legalLinks.ts';
import { planLabel } from './paymentPlan.ts';

/** Pakiet językowy z 18.12.2026: zakres dat, język maili i zaproszeń, kody błędów API, adresy dokumentów. */

const D = (y: number, m: number, d: number) => new Date(y, m - 1, d, 12);

test('zakres dat: pl / en / it bez zmian (dzień i miesiąc – pełna data końca)', () => {
  assert.equal(dateRangeText(D(2027, 8, 22), D(2027, 8, 27), 'pl'), '22 sierpnia – 27 sierpnia 2027');
  assert.equal(dateRangeText(D(2027, 8, 22), D(2027, 8, 27), 'en'), '22 August – 27 August 2027');
  assert.equal(dateRangeText(D(2027, 8, 22), D(2027, 8, 27), 'it'), '22 agosto – 27 agosto 2027');
  assert.equal(dateRangeText(D(2027, 8, 22), D(2027, 9, 3), 'pl'), '22 sierpnia – 3 września 2027');
  assert.equal(dateRangeText(D(2027, 12, 30), D(2028, 1, 2), 'en'), '30 December – 2 January 2028');
  assert.equal(dateRangeText(D(2026, 9, 4), D(2026, 9, 4), 'en'), '4 September 2026');
  assert.equal(dateRangeText(D(2026, 9, 4), undefined, 'pl'), '4 września 2026');
  // dokładnie to, co dawał dotychczasowy `formatDateRange` z frontu
  for (const lng of ['pl', 'en', 'it']) {
    const s = D(2027, 8, 22); const e = D(2027, 9, 3); const loc = dateLocaleOf(lng);
    const old = `${s.toLocaleDateString(loc, { day: 'numeric', month: 'long' })} – ${e.toLocaleDateString(loc, { day: 'numeric', month: 'long', year: 'numeric' })}`;
    assert.equal(dateRangeText(s, e, lng), old);
  }
  assert.equal(dateRangeText(undefined, undefined, 'pl'), '');
  assert.equal(dateRangeText('nie-data', undefined, 'pl'), '');
});

test('zakres dat: zh i ko — rok na początku, bez powtórzeń', () => {
  assert.equal(dateRangeText(D(2027, 8, 22), D(2027, 8, 27), 'zh'), '2027年8月22日–27日');
  assert.equal(dateRangeText(D(2027, 8, 22), D(2027, 9, 3), 'zh'), '2027年8月22日–9月3日');
  assert.equal(dateRangeText(D(2027, 12, 30), D(2028, 1, 2), 'zh'), '2027年12月30日–2028年1月2日');
  assert.equal(dateRangeText(D(2027, 8, 22), D(2027, 8, 22), 'zh'), '2027年8月22日');
  assert.equal(dateRangeText(D(2027, 8, 22), D(2027, 8, 27), 'zh-Hans'), '2027年8月22日–27日');
  assert.equal(dateRangeText(D(2027, 8, 22), D(2027, 8, 27), 'ko'), '2027년 8월 22일–27일');
  assert.equal(dateRangeText(D(2027, 8, 22), D(2027, 9, 3), 'ko'), '2027년 8월 22일–9월 3일');
  assert.equal(dateRangeText(D(2027, 12, 30), D(2028, 1, 2), 'ko'), '2027년 12월 30일–2028년 1월 2일');
  assert.equal(dateRangeText(D(2027, 8, 22), D(2027, 8, 22), 'ko'), '2027년 8월 22일');
});

test('zakres dat w czasie polskim (API): północ UTC nie przesuwa dnia', () => {
  // 22.08.2027 16:00 czasu polskiego … 27.08.2027 14:00; oraz koniec o 23:30 czasu polskiego (21:30 UTC)
  assert.equal(dateRangeText('2027-08-22T14:00:00Z', '2027-08-27T12:00:00Z', 'zh', 'Europe/Warsaw'), '2027年8月22日–27日');
  assert.equal(dateRangeText('2027-08-21T22:30:00Z', '2027-08-27T21:30:00Z', 'zh', 'Europe/Warsaw'), '2027年8月22日–27日');
  assert.equal(dateRangeText('2027-08-21T22:30:00Z', '2027-08-27T21:30:00Z', 'en', 'Europe/Warsaw'), '22 August – 27 August 2027');
  assert.equal(dateRangeText('2027-08-21T22:30:00Z', '2027-08-27T21:30:00Z', 'it', 'Europe/Warsaw'), '22 agosto – 27 agosto 2027');
});

test('język maila: znany język zostaje, inny → en, brak → pl; włoski ma własne maile', () => {
  assert.deepEqual([...MAIL_LANGS], ['pl', 'en', 'it', 'ko', 'zh']);
  assert.equal(mailLangOf('pl'), 'pl');
  assert.equal(mailLangOf('it'), 'it');
  assert.equal(mailLangOf('zh'), 'zh');
  assert.equal(mailLangOf('ko'), 'ko');
  assert.equal(mailLangOf('de'), 'en');
  assert.equal(mailLangOf(''), 'pl');
  assert.equal(mailLangOf(null), 'pl');
  assert.equal(mailLangOf(undefined), 'pl');
  assert.equal(cleanMailLang('zh-Hans'), 'zh');
  assert.equal(cleanMailLang(' EN-gb '), 'en');
  assert.equal(cleanMailLang('xx'), null);
  assert.equal(cleanMailLang(5), null);
});

test('język zaproszenia: zapisany przy zaproszeniu → domyślny eventu; polskie eventy bez zmian', () => {
  assert.equal(eventDefaultMailLang(['pl', 'en', 'it', 'ko', 'zh']), 'pl');
  assert.equal(eventDefaultMailLang(undefined), 'pl');
  assert.equal(eventDefaultMailLang([]), 'pl');
  assert.equal(eventDefaultMailLang(['en', 'it']), 'en');
  assert.equal(eventDefaultMailLang(['xx', 'ko']), 'ko');
  assert.equal(invitationMailLang(null, ['pl', 'en']), 'pl');
  assert.equal(invitationMailLang('zh', ['pl', 'en']), 'zh');
  assert.equal(invitationMailLang('??', ['en']), 'en');
  // „Zaproś gościa”: język strony zapraszającego → język jego zgłoszenia → domyślny eventu
  assert.equal(guestInviteLang('zh', 'en', ['pl', 'en', 'zh']), 'zh');
  assert.equal(guestInviteLang(undefined, 'it', ['pl', 'en', 'it']), 'it');
  assert.equal(guestInviteLang('', null, ['pl', 'en']), 'pl');
  assert.equal(guestInviteLang('pl', 'zh', ['pl', 'zh']), 'pl');
});

test('link z maila otwiera stronę w języku zaproszenia', () => {
  assert.equal(withLangParam('https://x.pl/i/abc', 'zh'), 'https://x.pl/i/abc?lang=zh');
  assert.equal(withLangParam('https://x.pl/r/uim?inv=abc', 'en'), 'https://x.pl/r/uim?inv=abc&lang=en');
  assert.equal(withLangParam('https://x.pl/g/abc#x', 'ko'), 'https://x.pl/g/abc?lang=ko#x');
  assert.equal(withLangParam('https://x.pl/i/abc?lang=it', 'zh'), 'https://x.pl/i/abc?lang=it');
  // polski bez jawnie zapisanego języka — link jak dotąd
  assert.equal(withLangParam('https://x.pl/i/abc', 'pl', false), 'https://x.pl/i/abc');
  assert.equal(withLangParam('https://x.pl/i/abc', 'pl', true), 'https://x.pl/i/abc?lang=pl');
  assert.equal(withLangParam('', 'zh'), '');
  assert.equal(pickMailText({ pl: 'Rekolekcje', en: 'Retreat' }, 'zh'), 'Retreat');
  assert.equal(pickMailText({ pl: 'Rekolekcje', en: 'Retreat', zh: '避静' }, 'zh'), '避静');
  assert.equal(pickMailText({ pl: 'Rekolekcje', en: 'Retreat' }, 'pl'), 'Rekolekcje');
  assert.equal(pickMailText('Tytuł', 'it'), 'Tytuł');
  assert.equal(pickMailText({}, 'it', 'event'), 'event');
});

test('nazwy rat po włosku (planLabel)', () => {
  assert.equal(planLabel('Zadatek', 'it'), 'Acconto');
  assert.equal(planLabel('Dopłata', 'it'), 'Saldo');
  assert.equal(planLabel('Zadatek', 'pl'), 'Zadatek');
  assert.equal(planLabel('Nietypowa nazwa', 'it'), 'Nietypowa nazwa');
});

test('kody błędów API: ciało odpowiedzi zachowuje dotychczasowe pola', () => {
  assert.deepEqual(
    withApiErrorCode({ statusCode: 403, message: 'Zapisy na to wydarzenie są już zamknięte.', error: 'Forbidden' }, 403, 'REGISTRATION_CLOSED'),
    { statusCode: 403, message: 'Zapisy na to wydarzenie są już zamknięte.', error: 'Forbidden', code: 'REGISTRATION_CLOSED' },
  );
  assert.deepEqual(
    withApiErrorCode({ statusCode: 503, message: 'Płatność online nie jest teraz dostępna.' }, 503, 'PAY_NOT_CONFIGURED'),
    { statusCode: 503, message: 'Płatność online nie jest teraz dostępna.', code: 'PAY_NOT_CONFIGURED' },
  );
  assert.deepEqual(
    withApiErrorCode('Tekst', 400, 'ROOM_OVER_CAPACITY', { name: 'Domek', cap: 5 }),
    { statusCode: 400, message: 'Tekst', code: 'ROOM_OVER_CAPACITY', params: { name: 'Domek', cap: 5 } },
  );
  assert.deepEqual(cleanApiErrorParams({ ok: 'a', n: 2, 'zły klucz': 'x', obj: {}, nan: NaN }), { ok: 'a', n: 2 });
  assert.equal(apiErrorKey('REGISTRATION_CLOSED'), 'apierr.REGISTRATION_CLOSED');
  assert.equal(apiErrorKey('ROOM_SOLD_OUT'), null);
  assert.equal(apiErrorKey(undefined), null);
});

test('kody błędów API: znany kod → tłumaczenie, nieznany albo brak tłumaczenia → dotychczasowy tekst', () => {
  const dict: Record<string, string> = { 'apierr.REGISTRATION_CLOSED': '本活动的报名已截止。', 'apierr.PAY_AMOUNT_BELOW_MIN': '金额不能低于 {{min}}。' };
  const tr = (key: string, p: Record<string, string | number>) => (dict[key] ?? '').replace(/\{\{(\w+)\}\}/g, (_, k) => String(p[k] ?? ''));
  assert.equal(apiErrorText({ code: 'REGISTRATION_CLOSED', message: 'Zapisy na to wydarzenie są już zamknięte.' }, tr), '本活动的报名已截止。');
  assert.equal(apiErrorText({ code: 'PAY_AMOUNT_BELOW_MIN', params: { min: 'US$5' }, message: 'pl' }, tr), '金额不能低于 US$5。');
  assert.equal(apiErrorText({ code: 'PAY_NO_EMAIL', message: 'Zgłoszenie nie ma adresu e-mail.' }, tr), 'Zgłoszenie nie ma adresu e-mail.');
  assert.equal(apiErrorText({ code: 'COS_NOWEGO', message: 'Tekst z API' }, tr), 'Tekst z API');
  assert.equal(apiErrorText({ message: 'Tekst z API' }, tr), 'Tekst z API');
  assert.equal(apiErrorText({ code: 'REGISTRATION_CLOSED', message: 'pl' }, (k) => k), 'pl');
  assert.equal(apiErrorText(null, tr), '');
});

test('adresy dokumentów: tylko https, zapas języków, brak adresu = brak linku', () => {
  assert.equal(isLegalUrl('https://icpemission.pl/rodo'), true);
  assert.equal(isLegalUrl('http://icpemission.pl/rodo'), false);
  assert.equal(isLegalUrl('/rodo'), false);
  assert.equal(isLegalUrl('javascript:alert(1)'), false);
  assert.equal(isLegalUrl('https://x'), false);
  assert.equal(isLegalUrl('https://a.pl/x"onclick'), false);
  const { links, notes } = normalizeLegalLinks({ privacy: { pl: ' https://a.pl/rodo ', en: 'https://a.pl/privacy', zh: '/rodo', xx: 'https://a.pl' }, terms: 'https://a.pl/regulamin', inne: 1 });
  assert.deepEqual(links, { privacy: { pl: 'https://a.pl/rodo', en: 'https://a.pl/privacy' }, terms: { pl: 'https://a.pl/regulamin' } });
  assert.equal(notes.length, 1);
  assert.equal(pickLegalUrl(links, 'privacy', 'pl'), 'https://a.pl/rodo');
  assert.equal(pickLegalUrl(links, 'privacy', 'zh-Hans'), 'https://a.pl/privacy');
  assert.equal(pickLegalUrl(links, 'terms', 'zh'), 'https://a.pl/regulamin');
  assert.equal(pickLegalUrl(emptyLegalLinks(), 'terms', 'pl'), null);
  assert.equal(pickLegalUrl(null, 'privacy', 'pl'), null);
  assert.deepEqual(normalizeLegalLinks(null).links, emptyLegalLinks());
});

// ── sprawdzenia na plikach repo ──────────────────────────────────────────────────────────────
function repoRoot(): string | null {
  const cands = [process.env.ICPE_REPO, join(homedir(), 'mnt', 'ICPEMission.pl registration funnel'), join(process.cwd(), '..', '..'), process.cwd()];
  for (const c of cands) if (c && existsSync(join(c, 'deploy', 'translation-catalog.cjs'))) return c;
  return null;
}
const REPO_MSG = 'Nie znaleziono repo (deploy/translation-catalog.cjs) — uruchom test z ICPE_REPO=<katalog repo>.';

test('repo: każdy kod błędu ma tłumaczenie w 5 językach z tymi samymi zmiennymi; API używa tylko znanych kodów', () => {
  const root = repoRoot();
  assert.ok(root, REPO_MSG);
  const vars = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort().join(',');
  const pl = JSON.parse(readFileSync(join(root, 'app/src/locales/pl.json'), 'utf8')).apierr as Record<string, string>;
  for (const lang of ['pl', 'en', 'it', 'ko', 'zh']) {
    const sec = JSON.parse(readFileSync(join(root, `app/src/locales/${lang}.json`), 'utf8')).apierr as Record<string, string>;
    assert.ok(sec, `brak sekcji apierr w ${lang}.json`);
    assert.deepEqual(Object.keys(sec).sort(), [...API_ERROR_CODES].sort(), `klucze apierr w ${lang}.json`);
    for (const code of API_ERROR_CODES) {
      assert.ok(sec[code].trim(), `${lang}: ${code} puste`);
      assert.equal(vars(sec[code]), vars(pl[code]), `${lang}: ${code} — inne zmienne niż w pl`);
    }
  }
  const used = new Set<string>();
  for (const f of ['api/src/registrations/registrations.service.ts', 'api/src/payments/online-payments.service.ts']) {
    const src = readFileSync(join(root, f), 'utf8');
    for (const m of src.matchAll(/'((?:REGISTRATION|INVITE|ROOM|LEADER|ACCOMMODATION|PAY)_[A-Z_]+)'/g)) {
      if ((API_ERROR_CODES as readonly string[]).includes(m[1])) used.add(m[1]);
    }
    assert.ok(src.includes("from '../common/coded-error'"), `${f}: brak importu coded()`);
  }
  assert.deepEqual([...used].sort(), [...API_ERROR_CODES].sort(), 'każdy kod jest rzucany przez API');
});

test('repo: każdy L(lang, {…}) w mailach gościa ma komplet pl / en / it / ko / zh; katalog tłumaczeń bez niesparsowanych pozycji', () => {
  const root = repoRoot();
  assert.ok(root, REPO_MSG);
  const src = readFileSync(join(root, 'api/src/notifications/notifications.service.ts'), 'utf8');
  // klucze najwyższego poziomu każdego obiektu `L(lang, { … })`
  const skipStr = (i: number): number => {
    const q = src[i]; i += 1;
    while (i < src.length) {
      const c = src[i];
      if (c === '\\') { i += 2; continue; }
      if (q === '`' && c === '$' && src[i + 1] === '{') { i = skipBr(i + 1); continue; }
      if (c === q) return i + 1;
      i += 1;
    }
    throw new Error('niezamknięty napis');
  };
  const skipBr = (i: number): number => {
    const close = ({ '{': '}', '[': ']', '(': ')' } as Record<string, string>)[src[i]]; i += 1;
    while (i < src.length) {
      const c = src[i];
      if (c === "'" || c === '"' || c === '`') { i = skipStr(i); continue; }
      if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); continue; }
      if (c === '{' || c === '[' || c === '(') { i = skipBr(i); continue; }
      if (c === close) return i + 1;
      i += 1;
    }
    throw new Error('niezamknięty nawias');
  };
  let count = 0;
  const bad: string[] = [];
  for (let at = src.indexOf('L(lang, {'); at >= 0; at = src.indexOf('L(lang, {', at + 1)) {
    const a = at + 'L(lang, '.length; const b = skipBr(a);
    const keys: string[] = [];
    let i = a + 1;
    while (i < b - 1) {
      while (i < b - 1 && /[\s,]/.test(src[i])) i += 1;
      if (i >= b - 1) break;
      if (src[i] === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); continue; }
      const k = i; while (src[i] !== ':') i += 1;
      keys.push(src.slice(k, i).trim()); i += 1;
      while (i < b - 1 && src[i] !== ',') {
        const c = src[i];
        if (c === "'" || c === '"' || c === '`') i = skipStr(i);
        else if (c === '{' || c === '[' || c === '(') i = skipBr(i);
        else i += 1;
      }
    }
    count += 1;
    if (keys.slice().sort().join(',') !== 'en,it,ko,pl,zh') bad.push(`linia ${src.slice(0, at).split('\n').length}: ${keys.join(', ')}`);
  }
  assert.ok(count >= 130, `za mało wywołań L(lang, …): ${count}`);
  assert.deepEqual(bad, [], 'wywołania L(lang, …) bez kompletu języków');

  const require = createRequire(import.meta.url);
  const { buildCatalog } = require(join(root, 'deploy', 'translation-catalog.cjs')) as { buildCatalog: (r: string) => { unparsed: unknown[]; items: Array<{ id: string; kind: string; values: Record<string, string> }> } };
  const cat = buildCatalog(root);
  assert.deepEqual(cat.unparsed, [], 'katalog tłumaczeń ma niesparsowane pozycje');
  const invite = cat.items.filter((it) => it.kind === 'mail' && Object.values(it.values).some((v) => typeof v === 'string' && v.includes('邀请您参加')));
  assert.ok(invite.length >= 2, 'maile zaproszeń są w katalogu tłumacza');
  for (const it of invite) for (const l of ['pl', 'en', 'it', 'ko', 'zh']) assert.ok(it.values[l], `${it.id}: brak ${l}`);
});
