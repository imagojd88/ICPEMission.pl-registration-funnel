/**
 * Test weryfikacji podpisu zdarzeń webhooka Stripe. Uruchomienie (bez instalowania czegokolwiek):
 *   node --experimental-strip-types --test api/test/stripe-verify.test.ts
 * Podpisy liczone w teście z ATRAPĄ sekretu (`whsec_PRZYKLAD`) — w repozytorium nie ma żadnych kluczy.
 * 15 grup przypadków z planu docs/21-plan-wdrozenie-stripe.md, sekcja 2.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyStripeEvent } from '../src/payments/stripe-verify.ts';
import type { StripeVerifyInput } from '../src/payments/stripe-verify.ts';

const SECRET = 'whsec_PRZYKLAD';
const OTHER = 'whsec_INNY_PRZYKLAD';
const NOW = new Date('2026-12-12T12:00:00Z');
const T = Math.floor(NOW.getTime() / 1000);

const sign = (body: string | Buffer, t: number | string = T, secret = SECRET) =>
  createHmac('sha256', secret).update(`${t}.`, 'utf8').update(body).digest('hex');

const EVENT = { id: 'evt_test_1', type: 'checkout.session.completed', livemode: false, created: T - 2, data: { object: { id: 'cs_test_1', payment_status: 'paid' } } };
const BODY = JSON.stringify(EVENT);

function run(over: Partial<StripeVerifyInput> = {}) {
  return verifyStripeEvent({ rawBody: BODY, header: `t=${T},v1=${sign(BODY)}`, secret: SECRET, expectLivemode: false, now: NOW, ...over });
}
const reason = (r: ReturnType<typeof run>) => (r.ok ? 'OK' : r.reason);

test('1. poprawny podpis, czas bieżący → ok, zwrócone id, type, livemode, object', () => {
  const r = run();
  assert.equal(r.ok, true);
  if (!r.ok) return;
  assert.equal(r.event.id, 'evt_test_1');
  assert.equal(r.event.type, 'checkout.session.completed');
  assert.equal(r.event.livemode, false);
  assert.equal(r.event.created, T - 2);
  assert.deepEqual(r.event.object, { id: 'cs_test_1', payment_status: 'paid' });
});

test('2. brak ciała / puste ciało → NO_BODY; brak nagłówka → NO_SIGNATURE; pusty sekret → NOT_CONFIGURED', () => {
  assert.equal(reason(run({ rawBody: null })), 'NO_BODY');
  assert.equal(reason(run({ rawBody: undefined })), 'NO_BODY');
  assert.equal(reason(run({ rawBody: '' })), 'NO_BODY');
  assert.equal(reason(run({ rawBody: Buffer.alloc(0) })), 'NO_BODY');
  assert.equal(reason(run({ header: null })), 'NO_SIGNATURE');
  assert.equal(reason(run({ header: undefined })), 'NO_SIGNATURE');
  assert.equal(reason(run({ header: '   ' })), 'NO_SIGNATURE');
  assert.equal(reason(run({ secret: '' })), 'NOT_CONFIGURED');
  // ciało ponad 1 MB
  const big = 'x'.repeat(1024 * 1024 + 1);
  assert.equal(reason(run({ rawBody: big, header: `t=${T},v1=${sign(big)}` })), 'NO_BODY');
});

test('3. nagłówek bez t= → NO_TIMESTAMP; t nieliczbowe / ujemne → BAD_HEADER; brak v1 (samo v0) → NO_V1', () => {
  assert.equal(reason(run({ header: `v1=${sign(BODY)}` })), 'NO_TIMESTAMP');
  assert.equal(reason(run({ header: `t=abc,v1=${sign(BODY, 'abc')}` })), 'BAD_HEADER');
  assert.equal(reason(run({ header: `t=-5,v1=${sign(BODY, '-5')}` })), 'BAD_HEADER');
  assert.equal(reason(run({ header: `t=0,v1=${sign(BODY, 0)}` })), 'BAD_HEADER');
  assert.equal(reason(run({ header: `t=1.5,v1=${sign(BODY, '1.5')}` })), 'BAD_HEADER');
  assert.equal(reason(run({ header: `t=,v1=${sign(BODY)}` })), 'BAD_HEADER');
  assert.equal(reason(run({ header: `t=${T},v0=${sign(BODY)}` })), 'NO_V1');
  assert.equal(reason(run({ header: `t=${T}` })), 'NO_V1');
});

test('4. v0 poprawne, v1 błędne → BAD_SIGNATURE (schemat v0 zawsze ignorowany)', () => {
  assert.equal(reason(run({ header: `t=${T},v0=${sign(BODY)},v1=${'0'.repeat(64)}` })), 'BAD_SIGNATURE');
  assert.equal(reason(run({ header: `t=${T},v1=${sign(BODY, T, OTHER)},v0=${sign(BODY)}` })), 'BAD_SIGNATURE');
});

test('5. dwa wpisy v1, poprawny jest drugi (rotacja sekretu) → ok', () => {
  assert.equal(reason(run({ header: `t=${T},v1=${sign(BODY, T, OTHER)},v1=${sign(BODY)}` })), 'OK');
  assert.equal(reason(run({ header: `t=${T},v1=${sign(BODY)},v1=${sign(BODY, T, OTHER)}` })), 'OK');
});

test('6. dodatkowe wpisy secret / destination / payload i nieznany x=1, dowolna kolejność → ok', () => {
  const h = `payload=a25aefc6,x=1,v1=${sign(BODY)},destination=we_PRZYKLAD,secret=whsec_****PRZY,v0=${'a'.repeat(64)},t=${T},cos-bez-znaku-rownosci`;
  assert.equal(reason(run({ header: h })), 'OK');
  // spacje wokół elementów (nagłówek w wielu wierszach sklejony przez pośrednika)
  assert.equal(reason(run({ header: ` t=${T} , v1=${sign(BODY)} ` })), 'OK');
  // wartość z dodatkowym „=” dzielona po PIERWSZYM znaku
  assert.equal(reason(run({ header: `t=${T},v1=${sign(BODY)},payload=a=b=c` })), 'OK');
});

test('7. ciało zmienione o jeden bajt (spacja, kolejność kluczy JSON) → BAD_SIGNATURE', () => {
  const header = `t=${T},v1=${sign(BODY)}`;
  assert.equal(reason(run({ rawBody: `${BODY} `, header })), 'BAD_SIGNATURE');
  assert.equal(reason(run({ rawBody: ` ${BODY}`, header })), 'BAD_SIGNATURE');
  const reordered = JSON.stringify({ type: EVENT.type, id: EVENT.id, livemode: false, created: EVENT.created, data: EVENT.data });
  assert.equal(reason(run({ rawBody: reordered, header })), 'BAD_SIGNATURE');
  assert.equal(reason(run({ rawBody: BODY.replace('paid', 'pais'), header })), 'BAD_SIGNATURE');
  // podpis policzony dla innego znacznika czasu
  assert.equal(reason(run({ header: `t=${T},v1=${sign(BODY, T - 1)}` })), 'BAD_SIGNATURE');
});

test('8. podpis policzony innym sekretem → BAD_SIGNATURE', () => {
  assert.equal(reason(run({ header: `t=${T},v1=${sign(BODY, T, OTHER)}` })), 'BAD_SIGNATURE');
  assert.equal(reason(run({ secret: OTHER })), 'BAD_SIGNATURE');
  // sekret bez prefiksu (gdyby ktoś go „zdekodował”) nie pasuje do podpisu liczonego pełnym sekretem
  assert.equal(reason(run({ secret: 'PRZYKLAD' })), 'BAD_SIGNATURE');
});

test('9. v1 o złej długości / nieszesnastkowe → BAD_SIGNATURE, bez wyjątku z timingSafeEqual', () => {
  const good = sign(BODY);
  for (const bad of [good.slice(0, 63), `${good}0`, good.slice(0, 32), '', 'zz'.repeat(32), `${good.slice(0, 63)}g`, 'ąę'.repeat(32), good.slice(0, 62) + '  ']) {
    assert.doesNotThrow(() => run({ header: `t=${T},v1=${bad}` }));
    assert.equal(reason(run({ header: `t=${T},v1=${bad}` })), 'BAD_SIGNATURE', JSON.stringify(bad));
  }
  // wielkie litery w zapisie szesnastkowym są tym samym podpisem
  assert.equal(reason(run({ header: `t=${T},v1=${good.toUpperCase()}` })), 'OK');
});

test('10. znacznik czasu starszy niż 300 s albo z przyszłości o ponad 300 s → TIMESTAMP_OUT_OF_TOLERANCE; granica → ok', () => {
  const at = (t: number) => run({ header: `t=${t},v1=${sign(BODY, t)}` });
  assert.equal(reason(at(T - 301)), 'TIMESTAMP_OUT_OF_TOLERANCE');
  assert.equal(reason(at(T + 301)), 'TIMESTAMP_OUT_OF_TOLERANCE');
  assert.equal(reason(at(T - 300)), 'OK');
  assert.equal(reason(at(T + 300)), 'OK');
  assert.equal(reason(at(T - 86400)), 'TIMESTAMP_OUT_OF_TOLERANCE');
  // własna tolerancja
  assert.equal(reason(run({ header: `t=${T - 61},v1=${sign(BODY, T - 61)}`, toleranceSec: 60 })), 'TIMESTAMP_OUT_OF_TOLERANCE');
  assert.equal(reason(run({ header: `t=${T - 60},v1=${sign(BODY, T - 60)}`, toleranceSec: 60 })), 'OK');
  // zły podpis ma pierwszeństwo przed kontrolą czasu (nie zdradzamy, że czas jest poprawny)
  assert.equal(reason(run({ header: `t=${T - 9999},v1=${'0'.repeat(64)}` })), 'BAD_SIGNATURE');
});

test('11. toleranceSec: 0 nie wyłącza sprawdzenia (traktowane jak domyślne 300)', () => {
  const old = T - 3600;
  for (const tol of [0, -1, NaN, Infinity]) {
    assert.equal(reason(run({ header: `t=${old},v1=${sign(BODY, old)}`, toleranceSec: tol })), 'TIMESTAMP_OUT_OF_TOLERANCE', String(tol));
  }
  assert.equal(reason(run({ header: `t=${T - 300},v1=${sign(BODY, T - 300)}`, toleranceSec: 0 })), 'OK');
  assert.equal(reason(run({ header: `t=${T - 301},v1=${sign(BODY, T - 301)}`, toleranceSec: 0 })), 'TIMESTAMP_OUT_OF_TOLERANCE');
});

test('12. poprawny podpis, ciało nie jest JSON-em → BAD_JSON; JSON bez id / type / data.object → BAD_EVENT', () => {
  const signed = (b: string) => run({ rawBody: b, header: `t=${T},v1=${sign(b)}` });
  assert.equal(reason(signed('to nie jest json')), 'BAD_JSON');
  assert.equal(reason(signed('{"id":')), 'BAD_JSON');
  assert.equal(reason(signed(JSON.stringify({ type: 'x', livemode: false, data: { object: {} } }))), 'BAD_EVENT');
  assert.equal(reason(signed(JSON.stringify({ id: 'evt_1', livemode: false, data: { object: {} } }))), 'BAD_EVENT');
  assert.equal(reason(signed(JSON.stringify({ id: 'evt_1', type: 'x', livemode: false }))), 'BAD_EVENT');
  assert.equal(reason(signed(JSON.stringify({ id: 'evt_1', type: 'x', livemode: false, data: {} }))), 'BAD_EVENT');
  assert.equal(reason(signed(JSON.stringify({ id: 'evt_1', type: 'x', livemode: false, data: { object: 'tekst' } }))), 'BAD_EVENT');
  assert.equal(reason(signed(JSON.stringify({ id: 'evt_1', type: 'x', livemode: false, data: { object: [1] } }))), 'BAD_EVENT');
  assert.equal(reason(signed('[]')), 'BAD_EVENT');
  assert.equal(reason(signed('null')), 'BAD_EVENT');
  assert.equal(reason(signed('"tekst"')), 'BAD_EVENT');
});

test('13. livemode niezgodne ze środowiskiem → LIVEMODE_MISMATCH (w obie strony)', () => {
  assert.equal(reason(run({ expectLivemode: true })), 'LIVEMODE_MISMATCH');
  const live = JSON.stringify({ ...EVENT, livemode: true });
  assert.equal(reason(run({ rawBody: live, header: `t=${T},v1=${sign(live)}`, expectLivemode: false })), 'LIVEMODE_MISMATCH');
  assert.equal(reason(run({ rawBody: live, header: `t=${T},v1=${sign(live)}`, expectLivemode: true })), 'OK');
  // brak pola livemode = zdarzenie nieprodukcyjne
  const none = JSON.stringify({ id: 'evt_2', type: 'x', data: { object: {} } });
  assert.equal(reason(run({ rawBody: none, header: `t=${T},v1=${sign(none)}`, expectLivemode: true })), 'LIVEMODE_MISMATCH');
  assert.equal(reason(run({ rawBody: none, header: `t=${T},v1=${sign(none)}`, expectLivemode: false })), 'OK');
});

test('14. ciało jako string i jako Buffer dają ten sam wynik; znaki spoza ASCII (UTF-8) → ok', () => {
  const body = JSON.stringify({ ...EVENT, data: { object: { id: 'cs_test_2', opis: 'Zażółć gęślą jaźń — 폴란드 波兰 €' } } });
  const header = `t=${T},v1=${sign(Buffer.from(body, 'utf8'))}`;
  const a = run({ rawBody: body, header });
  const b = run({ rawBody: Buffer.from(body, 'utf8'), header });
  assert.equal(a.ok, true);
  assert.deepEqual(a, b);
  if (a.ok) assert.equal((a.event.object as { opis: string }).opis, 'Zażółć gęślą jaźń — 폴란드 波兰 €');
  // podpis liczony z napisu i z bufora jest ten sam
  assert.equal(sign(body), sign(Buffer.from(body, 'utf8')));
});

test('15. nagłówek dłuższy niż 4 KB albo z ponad 20 wpisami → BAD_HEADER', () => {
  const long = `t=${T},v1=${sign(BODY)},payload=${'a'.repeat(4100)}`;
  assert.equal(reason(run({ header: long })), 'BAD_HEADER');
  const many = [`t=${T}`, `v1=${sign(BODY)}`, ...Array.from({ length: 19 }, (_, i) => `x${i}=1`)].join(',');
  assert.equal(many.split(',').length, 21);
  assert.equal(reason(run({ header: many })), 'BAD_HEADER');
  const twenty = [`t=${T}`, `v1=${sign(BODY)}`, ...Array.from({ length: 18 }, (_, i) => `x${i}=1`)].join(',');
  assert.equal(reason(run({ header: twenty })), 'OK');
});
