import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCardConfig, emptyCardConfig, publicCardConfig, cardHasGuestSections, UIM_CARD_PRESET, pickCardText,
  isCardDate, isLocalTime, isSafePartnerUrl, cardDueState, isAfterCardDue, cardGuestLock, dietOpenForGuest, roomVisibleToGuest,
  suggestCitizenship, needsPassport, normalizePassportNumber, maskPassport, validatePassport, passportExpiresBeforeEvent,
  nextDietStatus, normalizeFlightNo, normalizeTravelLegs, legLogisticsChanged, mergeLegForGuest, cardCompleteness,
  cardAdminFlags, arrivalRows, arrivalsCsvRows, partnerLinkFor, CARD_LANGS, CARD_LIMITS,
  type CardConfig, type TravelLegData,
} from './card.ts';

const UIM: CardConfig = normalizeCardConfig(UIM_CARD_PRESET).config;

test('konfiguracja: pusta, śmieci, idempotencja presetu UIM', () => {
  assert.deepEqual(normalizeCardConfig(null), { config: emptyCardConfig(), problems: [] });
  assert.deepEqual(normalizeCardConfig('x').config, emptyCardConfig());
  const n = normalizeCardConfig(UIM_CARD_PRESET);
  assert.deepEqual(n.problems, []);
  assert.deepEqual(n.config, UIM_CARD_PRESET);
  assert.deepEqual(normalizeCardConfig(n.config).config, n.config);
  // preset ma tekst „po co” we wszystkich 5 językach
  for (const l of CARD_LANGS) assert.ok(UIM.documents.purpose[l], l);
});

test('konfiguracja: walidacja pól i uwagi po polsku', () => {
  const n = normalizeCardConfig({
    dueDate: '2027-02-30',
    reminderDaysBefore: [3, 14, 14, -1, 'x', 200, 7, 1],
    travel: {
      enabled: true, required: 'both',
      airports: [{ code: 'krk', label: { pl: 'Kraków' } }, { code: 'KRK' }, { code: 'KATO' }],
      transportHelp: { enabled: true, partnerUrl: 'http://partner.example/x' },
    },
    documents: { enabled: true, required: true, fields: ['expiresOn', 'hack', 'nameAsInDoc'], retentionDaysAfterEvent: 9999 },
    diets: { review: true, editableUntil: '2027-08-10' },
    room: { showToGuestFrom: 'jutro', mailOnPublish: true },
    notes: { enabled: true },
    discounts: [
      { id: 'Rodzina', label: { pl: 'Rodzina wielodzietna' }, kind: 'pct', value: 10, fundedBy: 'donation_pool' },
      { id: 'rodzina', label: { pl: 'dubel' }, kind: 'pct', value: 5 },
      { id: 'zero', label: { pl: 'x' }, kind: 'pct', value: 150 },
      { id: 'bez-nazwy', label: {}, kind: 'amount', value: 100 },
      { id: 'ksiadz', label: { pl: 'Duchowny' }, kind: 'amount', value: 575.554 },
    ],
  });
  const c = n.config;
  assert.equal(c.dueDate, undefined);
  assert.deepEqual(c.reminderDaysBefore, [14, 7, 3, 1]);
  assert.deepEqual(c.travel.airports.map((a) => a.code), ['KRK']);
  assert.equal(c.travel.transportHelp.partnerUrl, undefined); // tylko https
  assert.deepEqual(c.documents.fields, ['number', 'expiresOn', 'nameAsInDoc']); // numer zawsze, kolejność stała, bez „hack”
  assert.equal(c.documents.retentionDaysAfterEvent, 30);
  assert.equal(c.diets.editableUntil, '2027-08-10');
  assert.equal(c.room.showToGuestFrom, undefined);
  assert.deepEqual(c.discounts.map((d) => [d.id, d.kind, d.value, d.fundedBy]), [
    ['rodzina', 'pct', 10, 'donation_pool'],
    ['ksiadz', 'amount', 575.55, 'organizer'],
  ]);
  assert.ok(n.problems.length >= 8);
  assert.ok(n.problems.every((p) => typeof p === 'string' && p.length > 5));
  // podróż wyłączona → wymagania „none”
  assert.equal(normalizeCardConfig({ travel: { enabled: false, required: 'both' } }).config.travel.required, 'none');
});

test('wersja publiczna: bez katalogu zniżek i z sekcjami tylko włączonymi', () => {
  const withDisc = normalizeCardConfig({ ...UIM_CARD_PRESET, discounts: [{ id: 'a', label: { pl: 'A' }, kind: 'pct', value: 5 }] }).config;
  const pub = publicCardConfig(withDisc);
  assert.equal('discounts' in pub, false);
  assert.equal(pub.travel?.required, 'both');
  assert.deepEqual(pub.travel?.transportHelp, { partnerUrl: null, partnerLabel: null });
  assert.equal(publicCardConfig(emptyCardConfig()).travel, null);
  assert.equal(publicCardConfig(emptyCardConfig()).documents, null);
  assert.equal(cardHasGuestSections(emptyCardConfig()), false);
  assert.equal(cardHasGuestSections(UIM), true);
});

test('daty, czas lokalny, link partnera, teksty', () => {
  assert.equal(isCardDate('2027-07-31'), true);
  assert.equal(isCardDate('2027-02-29'), false);
  assert.equal(isLocalTime('2027-08-21T14:35'), true);
  assert.equal(isLocalTime('2027-08-21T24:00'), false);
  assert.equal(isLocalTime('2027-08-21 14:35'), false);
  assert.equal(isSafePartnerUrl('https://partner.example/?ref=icpe'), true);
  assert.equal(isSafePartnerUrl('https://user:pw@partner.example'), false);
  assert.equal(isSafePartnerUrl('javascript:alert(1)'), false);
  assert.equal(pickCardText({ pl: 'A', en: 'B' }, 'ko'), 'B');
  assert.equal(pickCardText({ pl: 'A' }, 'it'), 'A');
});

test('termin umowny (D7): nie blokuje edycji, tylko oznacza', () => {
  assert.equal(cardDueState(UIM, '2027-06-01'), 'open');
  assert.equal(cardDueState(UIM, '2027-07-20'), 'soon');
  assert.equal(cardDueState(UIM, '2027-07-31'), 'soon');
  assert.equal(cardDueState(UIM, '2027-08-01'), 'overdue');
  assert.equal(cardDueState(emptyCardConfig(), '2027-08-01'), 'none');
  assert.equal(isAfterCardDue(UIM, '2027-08-05'), true);
  // po terminie, po opłaceniu i w trakcie wydarzenia — edycja dalej możliwa
  assert.equal(cardGuestLock('CONFIRMED', '2027-08-27', '2027-08-05'), null);
  assert.equal(cardGuestLock('CONFIRMED', '2027-08-27', '2027-08-25'), null);
  assert.equal(cardGuestLock('CONFIRMED', '2027-08-27', '2027-08-28'), 'ENDED');
  assert.equal(cardGuestLock('CANCELLED', '2027-08-27', '2027-01-20'), 'CANCELLED');
  // twardy termin tylko dla diet, opcjonalny
  assert.equal(dietOpenForGuest(UIM, '2027-08-20'), true);
  assert.equal(dietOpenForGuest({ diets: { review: true, editableUntil: '2027-08-08' } }, '2027-08-09'), false);
  assert.equal(roomVisibleToGuest(UIM, '2027-08-20'), false);
  assert.equal(roomVisibleToGuest({ room: { showToGuestFrom: '2027-08-01', mailOnPublish: true } }, '2027-08-01'), true);
});

test('obywatelstwo i paszport tylko od obcokrajowców (D9)', () => {
  assert.equal(suggestCitizenship('it'), 'IT');
  assert.equal(suggestCitizenship('Polska'), null);
  assert.equal(needsPassport({ citizenship: 'PL' }, UIM), false);
  assert.equal(needsPassport({ citizenship: 'KR' }, UIM), true);
  assert.equal(needsPassport({ citizenship: null }, UIM), false);
  assert.equal(needsPassport({ citizenship: 'PL', passportRequested: true }, UIM), true);
  assert.equal(needsPassport({ citizenship: 'IT', passportRequested: false }, UIM), false);
  assert.equal(needsPassport({ citizenship: 'IT' }, emptyCardConfig()), false); // sekcja wyłączona
});

test('paszport: normalizacja, maska, walidacja tylko pól z konfiguracji', () => {
  assert.equal(normalizePassportNumber(' ya 123-4567 '), 'YA1234567');
  assert.equal(normalizePassportNumber('12'), null);
  assert.equal(normalizePassportNumber('AB#12345'), null);
  assert.equal(maskPassport('4567'), '•••• 4567');
  assert.equal(maskPassport(''), '');
  const ok = validatePassport(
    { number: 'm1234 5678', issuingCountry: 'kr', expiresOn: '2030-01-01', nameAsInDoc: 'KIM  MIN-JUN', birthDate: '1980-01-01', secret: 'x' },
    UIM.documents.fields,
    '2027-01-20',
  );
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.deepEqual(ok.value, { number: 'M12345678', last4: '5678', issuingCountry: 'KR', expiresOn: '2030-01-01', nameAsInDoc: 'KIM MIN-JUN', birthDate: null });
  }
  const bad = validatePassport({ number: '', expiresOn: '2026-01-01', nameAsInDoc: '김민준', issuingCountry: 'Korea' }, UIM.documents.fields, '2027-01-20');
  assert.equal(bad.ok, false);
  if (!bad.ok) assert.deepEqual(bad.errors.sort(), ['EXPIRES_ON', 'ISSUING_COUNTRY', 'MISSING', 'NAME']);
  assert.equal(validatePassport({ number: 'AB123456', nameAsInDoc: 'Łukasz Żółć' }, UIM.documents.fields).ok, true);
  assert.equal(passportExpiresBeforeEvent('2027-08-01', '2027-08-27'), true);
  assert.equal(passportExpiresBeforeEvent('2028-01-01', '2027-08-27'), false);
});

test('diety: status po zmianie', () => {
  assert.equal(nextDietStatus('', 'Bez mięsa', null, true), 'PENDING');
  assert.equal(nextDietStatus('Bez mięsa', ' bez  mięsa ', 'ACCEPTED', true), 'ACCEPTED');
  assert.equal(nextDietStatus('Bez mięsa', 'Wegańska', 'ACCEPTED', true), 'PENDING');
  assert.equal(nextDietStatus('Bez mięsa', '', 'ACCEPTED', true), null);
  assert.equal(nextDietStatus('', 'Bez mięsa', null, false), null);
  assert.equal(nextDietStatus('', 'Bez glutenu', null, true, 'admin', true), 'ACCEPTED');
});

test('numer lotu', () => {
  assert.equal(normalizeFlightNo('lo3921'), 'LO 3921');
  assert.equal(normalizeFlightNo('FR-1902'), 'FR 1902');
  assert.equal(normalizeFlightNo('W6 1234'), 'W6 1234');
  assert.equal(normalizeFlightNo('KE 5913'), 'KE 5913');
  assert.equal(normalizeFlightNo('1234'), null);
  assert.equal(normalizeFlightNo('pociąg'), null);
});

const PIDS = ['p1', 'p2', 'p3'];

test('odcinki podróży: normalizacja, skład, prośba o transport', () => {
  const r = normalizeTravelLegs(
    [
      { direction: 'DEPARTURE', mode: 'PLANE', airport: 'krk', flightNo: 'lo3922', localTime: '2027-08-27T18:10', participantIds: ['p1', 'p2', 'p3'] },
      { direction: 'ARRIVAL', mode: 'PLANE', airport: 'KTW', flightNo: 'w6 1234', localTime: '2027-08-22T11:00', participantIds: ['p3'], transportHelp: 'HANDLED', transportNeeds: { childSeats: 1, wheelchair: 'tak' } },
      { direction: 'ARRIVAL', mode: 'CAR', localTime: '2027-08-21T20:00', participantIds: ['p1', 'p2'], airport: 'XXX', flightNo: '???', transportHelp: 'REQUESTED' },
    ],
    PIDS,
    UIM,
  );
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const [a1, a2, d1] = r.legs;
  assert.equal(a1.mode, 'CAR');
  assert.equal(a1.airport, null); // samochód — lotnisko i lot ignorowane
  assert.equal(a1.flightNo, null);
  assert.equal(a1.transportHelp, 'REQUESTED');
  assert.equal(a1.transportPersons, 2);
  assert.equal(a2.flightNo, 'W6 1234');
  assert.equal(a2.transportHelp, 'REQUESTED'); // gość nie ustawia HANDLED
  assert.deepEqual(a2.transportNeeds, { childSeats: 1 });
  assert.equal(d1.airport, 'KRK');
  assert.deepEqual(d1.participantIds, []); // wszyscy = całe zgłoszenie
  // błędy
  const e = normalizeTravelLegs(
    [
      { direction: 'X', mode: 'PLANE', localTime: '2027-08-22T11:00' },
      { direction: 'ARRIVAL', mode: 'PLANE', airport: 'KATO', localTime: '2027-08-22T11:00' },
      { direction: 'ARRIVAL', mode: 'PLANE', airport: 'KRK', localTime: '22.08 11:00' },
      { direction: 'ARRIVAL', mode: 'TRAIN', localTime: '2027-08-22T11:00', participantIds: ['obcy'] },
      { direction: 'ARRIVAL', mode: 'PLANE', airport: 'KRK', flightNo: '12345', localTime: '2027-08-22T11:00' },
    ],
    PIDS,
    UIM,
  );
  assert.equal(e.ok, false);
  if (!e.ok) assert.deepEqual(e.errors.map((x) => x.error), ['DIRECTION', 'AIRPORT', 'TIME', 'PARTICIPANTS', 'FLIGHT_NO']);
  assert.equal(normalizeTravelLegs(Array(CARD_LIMITS.legs + 1).fill({}), PIDS, UIM).ok, false);
  // prośba o transport wyłączona w evencie → zawsze NONE
  const off = normalizeTravelLegs([{ direction: 'ARRIVAL', mode: 'TRAIN', localTime: '2027-08-22T11:00', transportHelp: 'REQUESTED' }], PIDS, emptyCardConfig());
  assert.equal(off.ok && off.legs[0].transportHelp, 'NONE');
});

test('„załatwiony” transport wraca do „zgłoszony” po zmianie logistyki', () => {
  const base: TravelLegData = {
    direction: 'ARRIVAL', mode: 'PLANE', airport: 'KRK', carrier: null, flightNo: 'LO 3921', fromPlace: null,
    localTime: '2027-08-21T14:35', participantIds: [], transportHelp: 'REQUESTED', transportPersons: 3, transportNeeds: null, note: null,
  };
  const handled = { ...base, transportHelp: 'HANDLED' as const };
  assert.equal(mergeLegForGuest(handled, { ...base, note: 'zmiana uwagi' }), 'HANDLED');
  assert.equal(mergeLegForGuest(handled, { ...base, localTime: '2027-08-21T16:00' }), 'REQUESTED');
  assert.equal(mergeLegForGuest(handled, { ...base, transportHelp: 'NONE' }), 'NONE');
  assert.equal(mergeLegForGuest(null, base), 'REQUESTED');
  assert.equal(legLogisticsChanged(base, { ...base, participantIds: ['p1'] }), true);
});

test('kompletność: rodzina, osobne loty, obcokrajowcy, lista rezerwowa, anulowane', () => {
  const participants = [
    { id: 'p1', citizenship: 'PL' },
    { id: 'p2', citizenship: 'IT', hasPassport: true },
    { id: 'p3', citizenship: null },
  ];
  const legs = [
    { direction: 'ARRIVAL' as const, participantIds: [], transportHelp: 'NONE' as const },
    { direction: 'DEPARTURE' as const, participantIds: ['p1', 'p2'], transportHelp: 'REQUESTED' as const },
  ];
  const c = cardCompleteness(UIM, { status: 'CONFIRMED', participants, legs });
  // 3 os. × (przyjazd + wyjazd + obywatelstwo) + paszport p2 = 10
  assert.equal(c.total, 10);
  assert.deepEqual(c.missing, [{ key: 'departure', participantId: 'p3' }, { key: 'citizenship', participantId: 'p3' }]);
  assert.equal(c.done, 8);
  // p3 podaje obywatelstwo KR → potrzebny paszport
  const c2 = cardCompleteness(UIM, { status: 'CONFIRMED', participants: [...participants.slice(0, 2), { id: 'p3', citizenship: 'KR' }], legs });
  assert.deepEqual(c2.missing.map((m) => m.key), ['departure', 'passport']);
  // lista rezerwowa: bez podróży
  const w = cardCompleteness(UIM, { status: 'WAITLIST', participants, legs: [] });
  assert.equal(w.total, 4);
  assert.deepEqual(cardCompleteness(UIM, { status: 'CANCELLED', participants, legs: [] }), { done: 0, total: 0, missing: [], complete: true });
  assert.equal(cardCompleteness(emptyCardConfig(), { status: 'CONFIRMED', participants, legs: [] }).complete, true);
  const f = cardAdminFlags(UIM, {
    status: 'CONFIRMED',
    participants: [{ id: 'p1', dietary: 'Bez mięsa', dietStatus: 'PENDING' }, { id: 'p2', dietary: 'Wegańska', dietStatus: 'NEEDS_CONTACT' }, { id: 'p3', dietary: '' }],
    legs,
  });
  assert.deepEqual(f, { dietPending: 1, dietNeedsContact: 1, transportRequested: 1, incomplete: true });
});

test('zestawienie przyjazdów i CSV', () => {
  const leg = (o: Partial<TravelLegData>): TravelLegData => ({
    direction: 'ARRIVAL', mode: 'PLANE', airport: 'KRK', carrier: null, flightNo: 'LO 1', fromPlace: null,
    localTime: '2027-08-21T14:35', participantIds: [], transportHelp: 'NONE', transportPersons: null, transportNeeds: null, note: null, ...o,
  });
  const rows = arrivalRows([
    {
      id: 'r1', status: 'CONFIRMED', contact: { firstName: 'Anna', lastName: 'Nowak', phone: '+48 1' },
      participants: [{ id: 'a', firstName: 'Anna', lastName: 'Nowak' }, { id: 'b', firstName: 'Jan', lastName: 'Nowak' }],
      legs: [leg({ localTime: '2027-08-22T09:00', participantIds: ['b'], transportHelp: 'REQUESTED', transportPersons: 1, transportNeeds: { childSeats: 1 } }), leg({ direction: 'DEPARTURE', localTime: '2027-08-27T10:00' })],
    },
    { id: 'r2', status: 'CANCELLED', contact: {}, participants: [{ id: 'x' }], legs: [leg({})] },
    { id: 'r3', status: 'AWAITING_TRANSFER', contact: { firstName: 'Kim' }, participants: [{ id: 'k', firstName: 'Kim' }], legs: [leg({ airport: 'KTW' })] },
  ]);
  assert.deepEqual(rows.map((r) => [r.direction, r.date, r.registrationId, r.persons]), [
    ['ARRIVAL', '2027-08-21', 'r3', 1],
    ['ARRIVAL', '2027-08-22', 'r1', 1],
    ['DEPARTURE', '2027-08-27', 'r1', 2],
  ]);
  const csv = arrivalsCsvRows(rows, true);
  assert.equal(csv.length, 2);
  assert.equal(csv[1][7], 'Jan Nowak');
  assert.equal(csv[1][10], '1');
  assert.equal(arrivalsCsvRows(rows).length, 4);
});

test('link partnera z parametrami odcinka, bez danych osobowych', () => {
  assert.equal(
    partnerLinkFor('https://partner.example/book?ref=icpe&from={airport}&d={date}&t={time}&pax={persons}', { airport: 'KRK', localTime: '2027-08-21T14:35', transportPersons: 3 }),
    'https://partner.example/book?ref=icpe&from=KRK&d=2027-08-21&t=14%3A35&pax=3',
  );
  assert.equal(partnerLinkFor('https://p.example/x', { airport: 'OTHER', localTime: '2027-08-21T14:35', transportPersons: null }), 'https://p.example/x');
  assert.equal(partnerLinkFor('http://p.example/x', { airport: 'KRK', localTime: '2027-08-21T14:35', transportPersons: 1 }), null);
  assert.equal(partnerLinkFor(null, { airport: 'KRK', localTime: '2027-08-21T14:35', transportPersons: 1 }), null);
});
