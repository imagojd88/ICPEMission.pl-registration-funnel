import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeDeclarationsConfig, publicDeclarations, pickDeclarationText, declarationToday, declarationOpenForGuest,
  declarationGuestLock, cleanDeclarationChoice, readDeclarations, isDeclared, applyDeclarationChoice,
  matchPreviousDeclarations, summarizeDeclarations, declarationCsvRows, declarationExportText, declaredLines,
  isDeclarationDate, emptyDeclarationsConfig, UIM_OUTREACH_PRESET, DECLARATION_LANGS, DECLARATION_LIMITS,
  type DeclarationsConfig,
} from './declarations.ts';
import { buildPriceInput, computePrice, type PricingConfig } from './pricing.ts';

const CFG: DeclarationsConfig = { version: 1, items: [{ ...UIM_OUTREACH_PRESET, changeUntil: '2027-08-01' }] };

test('normalizacja: znane pola, 5 języków, limity, identyfikatory', () => {
  assert.deepEqual(normalizeDeclarationsConfig(null), { config: emptyDeclarationsConfig(), problems: [] });
  assert.deepEqual(normalizeDeclarationsConfig('śmieci').config.items, []);
  const n = normalizeDeclarationsConfig({
    version: 7,
    secret: 'x',
    items: [
      { id: 'Ewangelizacja', enabled: true, label: { pl: '  Chcę  jechać ', en: 'I want', de: 'Ich will', zh: 5 }, description: { pl: '' }, changeUntil: '2027-08-01', price: 100 },
      { id: 'ewangelizacja', enabled: true, label: { pl: 'Druga' } },
      { id: 'zły id!', enabled: true, label: {} },
      'nie obiekt',
      { id: 'x', enabled: false, label: { en: 'x'.repeat(500) }, changeUntil: '2027-02-30' },
    ],
  });
  const [a, b, c, d] = n.config.items;
  assert.equal(n.config.version, 1);
  assert.deepEqual(Object.keys(n.config), ['version', 'items']);
  assert.deepEqual(a, { id: 'ewangelizacja', enabled: true, label: { pl: 'Chcę jechać', en: 'I want' }, changeUntil: '2027-08-01' });
  assert.equal(b.id, 'deklaracja-1'); // powtórzony identyfikator
  assert.equal(c.id, 'deklaracja-2');
  assert.equal(c.enabled, false); // brak etykiety → nie może być włączona
  assert.equal(d.label.en!.length, DECLARATION_LIMITS.label);
  assert.equal(d.changeUntil, undefined); // 30 lutego
  assert.equal(n.config.items.length, 4);
  assert.equal(n.problems.length, 4);
  // idempotencja
  assert.deepEqual(normalizeDeclarationsConfig(n.config), { config: n.config, problems: [] });
  // limit liczby
  const many = normalizeDeclarationsConfig({ items: Array.from({ length: 9 }, (_, i) => ({ id: `d${i}`, enabled: true, label: { pl: 'x' } })) });
  assert.equal(many.config.items.length, DECLARATION_LIMITS.items);
  assert.equal(isDeclarationDate('2027-08-29'), true);
  assert.equal(isDeclarationDate('2027-8-29'), false);
  assert.equal(isDeclarationDate('2027-13-01'), false);
});

test('wersja publiczna: tylko włączone, bez danych osób', () => {
  assert.deepEqual(publicDeclarations(null), []);
  assert.deepEqual(publicDeclarations({ version: 1, items: [{ ...UIM_OUTREACH_PRESET, enabled: false }] }), []);
  const pub = publicDeclarations(CFG);
  assert.equal(pub.length, 1);
  assert.deepEqual(Object.keys(pub[0]).sort(), ['changeUntil', 'description', 'enabled', 'id', 'label']);
});

test('wybór języka: język → EN → PL → pierwszy', () => {
  const t = { pl: 'PL', en: 'EN', ko: 'KO' };
  assert.equal(pickDeclarationText(t, 'ko'), 'KO');
  assert.equal(pickDeclarationText(t, 'ko-KR'), 'KO');
  assert.equal(pickDeclarationText(t, 'zh'), 'EN');
  assert.equal(pickDeclarationText({ pl: 'PL' }, 'it'), 'PL');
  assert.equal(pickDeclarationText({ it: 'IT' }, 'ko'), 'IT');
  assert.equal(pickDeclarationText({ zh: '  ' }, 'zh'), '');
  assert.equal(pickDeclarationText(null, 'pl'), '');
  assert.equal(pickDeclarationText(undefined, undefined), '');
});

test('gotowa treść UIM: komplet 5 języków, daty, terminologia', () => {
  for (const l of DECLARATION_LANGS) {
    assert.ok(UIM_OUTREACH_PRESET.label[l], `etykieta ${l}`);
    assert.ok(UIM_OUTREACH_PRESET.description![l], `opis ${l}`);
    assert.ok(UIM_OUTREACH_PRESET.label[l]!.length <= DECLARATION_LIMITS.label);
    assert.ok(UIM_OUTREACH_PRESET.description![l]!.length <= DECLARATION_LIMITS.description);
    assert.match(UIM_OUTREACH_PRESET.label[l]!, /27.29/);
    assert.match(UIM_OUTREACH_PRESET.description![l]!, /2027/);
  }
  assert.equal(UIM_OUTREACH_PRESET.label.pl, 'Chcę wziąć udział w akcji ewangelizacyjnej po rekolekcjach (27–29.08)');
  assert.equal(UIM_OUTREACH_PRESET.label.en, 'I would like to take part in the evangelisation outreach after the retreat (27–29 August)');
  assert.match(UIM_OUTREACH_PRESET.label.zh!, /避静.*福传/);
  assert.match(UIM_OUTREACH_PRESET.label.ko!, /피정.*복음화/);
  assert.match(UIM_OUTREACH_PRESET.label.it!, /evangelizzazione dopo il ritiro/);
  assert.deepEqual(normalizeDeclarationsConfig({ items: [UIM_OUTREACH_PRESET] }), { config: { version: 1, items: [UIM_OUTREACH_PRESET] }, problems: [] });
});

test('termin zmian gościa: czas polski, dzień terminu włącznie', () => {
  assert.equal(declarationToday(new Date('2027-08-01T21:59:00Z')), '2027-08-01');
  assert.equal(declarationToday(new Date('2027-08-01T22:00:00Z')), '2027-08-02'); // północ w Warszawie (lato, UTC+2)
  assert.equal(declarationToday(new Date('2027-01-15T22:59:00Z')), '2027-01-15'); // zima, UTC+1
  assert.equal(declarationToday(new Date('2027-01-15T23:00:00Z')), '2027-01-16');
  assert.equal(declarationOpenForGuest({}, '2099-01-01'), true);
  assert.equal(declarationOpenForGuest({ changeUntil: '2027-08-01' }, '2027-07-31'), true);
  assert.equal(declarationOpenForGuest({ changeUntil: '2027-08-01' }, '2027-08-01'), true);
  assert.equal(declarationOpenForGuest({ changeUntil: '2027-08-01' }, '2027-08-02'), false);
  const def = CFG.items[0];
  assert.equal(declarationGuestLock(def, 'CONFIRMED', '2027-07-01'), null); // opłacone — nadal można
  assert.equal(declarationGuestLock(def, 'AWAITING_TRANSFER', '2027-08-01'), null);
  assert.equal(declarationGuestLock(def, 'WAITLIST', '2027-07-01'), null);
  assert.equal(declarationGuestLock(def, 'CANCELLED', '2027-07-01'), 'CANCELLED');
  assert.equal(declarationGuestLock(def, 'CONFIRMED', '2027-08-02'), 'DEADLINE');
  assert.equal(declarationGuestLock({ ...def, enabled: false }, 'CONFIRMED', '2027-07-01'), 'DISABLED');
  assert.equal(declarationGuestLock(null, 'CONFIRMED', '2027-07-01'), 'DISABLED');
});

test('wybór klienta i zapis przy uczestniku: znacznik czasu i źródło tylko przy zmianie stanu', () => {
  const defs = CFG.items;
  assert.deepEqual(cleanDeclarationChoice({ ewangelizacja: true, inne: true, __proto__: true }, defs), { ewangelizacja: true });
  assert.deepEqual(cleanDeclarationChoice({ ewangelizacja: 'true' }, defs), {});
  assert.deepEqual(cleanDeclarationChoice({ ewangelizacja: 1 }, defs), {});
  assert.deepEqual(cleanDeclarationChoice(['ewangelizacja'], defs), {});
  assert.deepEqual(cleanDeclarationChoice(null, defs), {});

  // brak wpisu + „nie” → nadal brak wpisu
  assert.deepEqual(applyDeclarationChoice(null, { ewangelizacja: false }, 'guest', 'T1'), { next: null, changed: [] });
  const a = applyDeclarationChoice(null, { ewangelizacja: true }, 'guest', 'T1');
  assert.deepEqual(a, { next: { ewangelizacja: { on: true, at: 'T1', by: 'guest' } }, changed: ['ewangelizacja'] });
  // to samo jeszcze raz → nic się nie zmienia (czas i źródło zostają)
  assert.deepEqual(applyDeclarationChoice(a.next, { ewangelizacja: true }, 'admin', 'T2'), { next: a.next, changed: [] });
  const b = applyDeclarationChoice(a.next, { ewangelizacja: false }, 'admin', 'T3');
  assert.deepEqual(b.next, { ewangelizacja: { on: false, at: 'T3', by: 'admin' } });
  assert.equal(isDeclared(a.next, 'ewangelizacja'), true);
  assert.equal(isDeclared(b.next, 'ewangelizacja'), false);
  assert.equal(isDeclared(null, 'ewangelizacja'), false);
  // inne deklaracje zostają nietknięte
  const c = applyDeclarationChoice({ inna: { on: true, at: 'T0', by: 'admin' } }, { ewangelizacja: true }, 'guest', 'T4');
  assert.deepEqual(c.next, { inna: { on: true, at: 'T0', by: 'admin' }, ewangelizacja: { on: true, at: 'T4', by: 'guest' } });
  // śmieci w bazie
  assert.deepEqual(readDeclarations({ ewangelizacja: 'tak', 'ZŁY ID': { on: true }, ok: { on: true, by: 'ktoś' } }), { ok: { on: true, at: '', by: 'guest' } });
  assert.deepEqual(readDeclarations([1, 2]), {});
});

test('edycja zgłoszenia: deklaracje wracają do właściwych osób', () => {
  const prev = [
    { firstName: 'Jan', lastName: 'Kowalski', declarations: 'J' },
    { firstName: 'Anna', lastName: 'Kowalska', declarations: 'A' },
    { firstName: 'Ola', lastName: 'Kowalska', declarations: 'O' },
  ];
  // bez zmian
  assert.deepEqual(matchPreviousDeclarations(prev, prev.map(({ firstName, lastName }) => ({ firstName, lastName }))), ['J', 'A', 'O']);
  // usunięta środkowa osoba → Ola nie dziedziczy po Annie
  assert.deepEqual(matchPreviousDeclarations(prev, [{ firstName: 'Jan', lastName: 'Kowalski' }, { firstName: 'Ola', lastName: 'Kowalska' }]), ['J', 'O']);
  // zmiana kolejności + nowa osoba
  assert.deepEqual(matchPreviousDeclarations(prev, [
    { firstName: 'ola', lastName: 'KOWALSKA' }, { firstName: 'Jan', lastName: 'Kowalski' }, { firstName: 'Anna', lastName: 'Kowalska' }, { firstName: 'Nowy', lastName: 'Gość' },
  ]), ['O', 'J', 'A', null]);
  // poprawka literówki przy tej samej liczbie osób → ta sama pozycja
  assert.deepEqual(matchPreviousDeclarations(prev, [
    { firstName: 'Jan', lastName: 'Kowalski' }, { firstName: 'Anna', lastName: 'Kowalska-Nowak' }, { firstName: 'Ola', lastName: 'Kowalska' },
  ]), ['J', 'A', 'O']);
  // zamiana osoby przy innej liczbie osób → nic nie dziedziczy
  assert.deepEqual(matchPreviousDeclarations(prev, [{ firstName: 'Piotr', lastName: 'Nowak' }]), [null]);
  assert.deepEqual(matchPreviousDeclarations([], [{ firstName: 'X' }]), [null]);
});

const on = (by: 'guest' | 'admin' = 'guest', at = '2027-02-01T10:00:00.000Z') => ({ ewangelizacja: { on: true, at, by } });
const REGS = [
  {
    id: 'r1', status: 'CONFIRMED', locale: 'pl',
    contact: { firstName: 'Jan', lastName: 'Kowalski', email: 'jan@example.com', phone: '+48 600 100 200', countryCode: 'pl' },
    participants: [
      { type: 'adult', firstName: 'Jan', lastName: 'Kowalski', age: 40, declarations: on() },
      { type: 'adult', firstName: 'Anna', lastName: 'Kowalska', age: 38, declarations: null },
      { type: 'child', firstName: 'Ola', lastName: 'Kowalska', age: 12, declarations: on('admin') },
      { type: 'child', firstName: 'Staś', lastName: 'Kowalski', age: 4, declarations: { ewangelizacja: { on: false, at: 'x', by: 'guest' } } },
    ],
  },
  { id: 'r2', status: 'PENDING', locale: 'ko', contact: { firstName: 'Min', lastName: 'Kim', email: 'min@example.com', countryCode: 'KR' }, participants: [{ type: 'ADULT', firstName: 'Min', lastName: 'Kim', declarations: on() }] },
  { id: 'r3', status: 'CANCELLED', locale: 'en', contact: { firstName: 'X', lastName: 'Y' }, participants: [{ type: 'adult', firstName: 'X', lastName: 'Y', declarations: on() }] },
  { id: 'r4', status: 'WAITLIST', locale: 'en', contact: { firstName: 'W', lastName: 'L' }, participants: [{ type: 'adult', firstName: 'W', lastName: 'L', declarations: on() }] },
  { id: 'r5', status: 'CONFIRMED', locale: 'it', contact: { firstName: 'Bez', lastName: 'Deklaracji' }, participants: [{ type: 'adult', firstName: 'Bez', lastName: 'Deklaracji' }] },
];

test('zestawienie chętnych: osoby z aktywnych zgłoszeń, dane zgłaszającego, CSV', () => {
  const [s] = summarizeDeclarations(CFG, REGS);
  assert.equal(s.id, 'ewangelizacja');
  assert.equal(s.label, UIM_OUTREACH_PRESET.label.pl);
  assert.equal(s.count, 3);
  assert.equal(s.registrations, 2);
  assert.deepEqual(s.people.map((p) => `${p.firstName} ${p.lastName}`), ['Min Kim', 'Ola Kowalska', 'Jan Kowalski']);
  const ola = s.people[1];
  assert.deepEqual(ola, {
    registrationId: 'r1', firstName: 'Ola', lastName: 'Kowalska', age: 12, child: true, countryCode: 'PL', registrant: 'Jan Kowalski',
    email: 'jan@example.com', phone: '+48 600 100 200', locale: 'pl', at: '2027-02-01T10:00:00.000Z', by: 'admin',
  });
  assert.equal(s.people[0].countryCode, 'KR');
  assert.equal(s.people[2].age, null); // wiek tylko dla dzieci
  const rows = declarationCsvRows(s);
  assert.equal(rows.length, 4);
  assert.equal(rows[0].length, rows[1].length);
  assert.deepEqual(rows[2], ['Ola', 'Kowalska', '12', 'PL', 'Jan Kowalski', 'jan@example.com', '+48 600 100 200', 'pl', '2027-02-01T10:00:00.000Z', 'administrator', 'r1']);
  // event bez deklaracji → puste zestawienie
  assert.deepEqual(summarizeDeclarations(null, REGS), []);
  // wyłączona deklaracja nadal jest w zestawieniu panelu (dane nie znikają)
  assert.equal(summarizeDeclarations({ version: 1, items: [{ ...UIM_OUTREACH_PRESET, enabled: false }] }, REGS)[0].count, 3);
});

test('kolumna eksportu i wiersz maila: kto zadeklarował', () => {
  assert.equal(declarationExportText(CFG, REGS[0].participants), `${UIM_OUTREACH_PRESET.label.pl}: Jan Kowalski, Ola Kowalska`);
  assert.equal(declarationExportText(CFG, REGS[4].participants), '');
  assert.equal(declarationExportText(null, REGS[0].participants), '');
  assert.deepEqual(declaredLines(CFG.items, REGS[0].participants, 'en'), [{ id: 'ewangelizacja', label: UIM_OUTREACH_PRESET.label.en, names: ['Jan Kowalski', 'Ola Kowalska'] }]);
  assert.deepEqual(declaredLines(CFG.items, REGS[4].participants, 'en'), []);
});

test('deklaracja nie wpływa na cenę: zgłoszenie z deklaracją = bez niej', () => {
  const pricing: PricingConfig = {
    formationFee: 100, mealsFee: 575, nights: 5,
    childBrackets: [{ ltAge: 3, multiplier: 0 }, { ltAge: 10, multiplier: 0.5 }],
    rooms: [{ id: 'place', name: 'Miejsce', cap: 8, perPerson: 125 }, { id: 'double', name: 'Dwójka', cap: 2, perPerson: 250, priceUnit: 'room' }],
    options: { transport: 0, bedding: 0 },
    discountCodes: {},
  };
  const people = [
    { type: 'adult' as const, age: 40 }, { type: 'adult' as const, age: 38 }, { type: 'child' as const, age: 12 }, { type: 'child' as const, age: 4 },
  ];
  const rooms = [{ roomId: 'double', participantIndexes: [0, 1] }, { roomId: 'place', participantIndexes: [2, 3] }];
  const without = computePrice(buildPriceInput(people, rooms, { transport: false, bedding: false }), pricing);
  // te same osoby z deklaracjami (pola nadmiarowe, jak w zapisie uczestnika)
  const withDecl = people.map((p, i) => ({ ...p, declarations: i < 2 ? { ewangelizacja: { on: true, at: 'T', by: 'guest' } } : undefined }));
  const withIt = computePrice(buildPriceInput(withDecl, rooms, { transport: false, bedding: false }), pricing);
  assert.ok(without.total > 0);
  assert.deepEqual(withIt, without);
  // wejście silnika wyceny w ogóle nie zawiera deklaracji
  assert.ok(!JSON.stringify(buildPriceInput(withDecl, rooms, {})).includes('ewangelizacja'));
});
