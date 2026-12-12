import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLiveStats, cleanLivePrivacy, isLiveKeyFormat, liveAgo, liveCountry, liveDisplayName, liveFlag, liveHoldsSpot,
  livePeopleLabel, livePhase, liveRooms, type LiveRegRow,
} from './liveScreen.ts';

const NOW = Date.parse('2027-01-16T09:30:00Z');
const row = (id: string, minAgo: number, people: number, extra: Partial<LiveRegRow> = {}): LiveRegRow => ({
  id, status: 'AWAITING_TRANSFER', createdAt: new Date(NOW - minAgo * 60_000).toISOString(), people,
  firstName: 'Anna', lastName: 'Kowalska', countryCode: 'PL', paidAt: null, ...extra,
});

test('liveDisplayName: imię i pierwsza litera nazwiska, nigdy pełne nazwisko', () => {
  assert.equal(liveDisplayName('Anna', 'Kowalska'), 'Anna K.');
  assert.equal(liveDisplayName('  anna maria ', ' kowalska-nowak'), 'Anna K.');
  assert.equal(liveDisplayName('Anna Kowalska', ''), 'Anna');
  assert.equal(liveDisplayName('Łukasz', 'Żak'), 'Łukasz Ż.');
  assert.equal(liveDisplayName('Anna', "'O'Brien"), 'Anna O.');
  assert.equal(liveDisplayName('Jean-Pierre', 'Dupont'), 'Jean-Pierre D.');
  assert.equal(liveDisplayName('지민', '김'), '지민');
  assert.equal(liveDisplayName('anna@example.com', 'Kowalska'), null);
  assert.equal(liveDisplayName('500600700', 'Kowalska'), null);
  assert.equal(liveDisplayName('', 'Kowalska'), null);
  assert.equal(liveDisplayName(undefined, undefined), null);
  assert.equal(liveDisplayName('Aleksandrabardzodlugieimieponaddwadziescia', 'X')!.length, 20 + 3);
});

test('poziomy prywatności, klucz, kraj, flaga', () => {
  assert.equal(cleanLivePrivacy('country'), 'country');
  assert.equal(cleanLivePrivacy('off'), 'off');
  assert.equal(cleanLivePrivacy('cokolwiek'), 'name');
  assert.equal(cleanLivePrivacy(undefined), 'name');
  assert.equal(isLiveKeyFormat('abcDEF0123456789_-abcd'), true);
  assert.equal(isLiveKeyFormat('krotki'), false);
  assert.equal(isLiveKeyFormat('abcDEF0123456789_-ab cd'), false);
  assert.equal(isLiveKeyFormat(null), false);
  assert.equal(liveCountry('pl'), 'PL');
  assert.equal(liveCountry('Polska'), null);
  assert.equal(liveFlag('PL'), '🇵🇱');
  assert.equal(liveFlag('??'), '');
  assert.equal(liveHoldsSpot('CANCELLED'), false);
  assert.equal(liveHoldsSpot('WAITLIST'), false);
  assert.equal(liveHoldsSpot('PENDING_PAYMENT'), true);
});

test('buildLiveStats: licznik osób, anulowane i lista rezerwowa poza licznikiem', () => {
  const rows = [
    row('a', 30, 2),
    row('b', 20, 0, { countryCode: 'IT' }), // bez uczestników = 1 osoba
    row('c', 5, 4, { status: 'CONFIRMED', paidAt: new Date(NOW - 3 * 60_000).toISOString(), countryCode: 'it' }),
    row('d', 4, 5, { status: 'CANCELLED', paidAt: new Date(NOW - 60_000).toISOString() }),
    row('e', 3, 3, { status: 'WAITLIST', countryCode: 'KR' }),
    row('f', 1, 1, { countryCode: 'Niemcy' }),
  ];
  const s = buildLiveStats(rows, { now: NOW, capacity: 200, privacy: 'name' });
  assert.equal(s.taken, 2 + 1 + 4 + 1);
  assert.equal(s.capacity, 200);
  assert.equal(s.left, 192);
  assert.equal(s.full, false);
  assert.equal(s.registrations, 4);
  assert.equal(s.paidRegistrations, 1);
  assert.equal(s.countries, 2); // PL, IT; „Niemcy” to nie kod
  assert.equal(s.recentRegistrations, 2); // c (5 min) i f (1 min)
  assert.deepEqual(s.events.map((e) => e.id), ['r-f', 'p-c', 'r-c', 'r-b', 'r-a']);
  assert.equal(s.events.some((e) => e.id.endsWith('-d') || e.id.endsWith('-e')), false);
  assert.equal(s.events.find((e) => e.id === 'r-c')!.paid, true);
  assert.equal(s.events.find((e) => e.id === 'r-a')!.paid, false);
});

test('buildLiveStats: limit osiągnięty, przekroczony, brak limitu', () => {
  const rows = [row('a', 2, 3), row('b', 1, 2)];
  const full = buildLiveStats(rows, { now: NOW, capacity: 5, privacy: 'off' });
  assert.deepEqual([full.taken, full.left, full.full], [5, 0, true]);
  const over = buildLiveStats(rows, { now: NOW, capacity: 4, privacy: 'off' });
  assert.deepEqual([over.taken, over.left, over.full], [5, 0, true]);
  const none = buildLiveStats(rows, { now: NOW, capacity: null, privacy: 'off' });
  assert.deepEqual([none.capacity, none.left, none.full], [null, null, false]);
  assert.deepEqual([buildLiveStats(rows, { now: NOW, capacity: 0, privacy: 'off' }).capacity], [null]);
});

test('buildLiveStats: obcinanie do poziomu prywatności', () => {
  const rows = [row('a', 2, 2, { paidAt: new Date(NOW - 60_000).toISOString() })];
  const name = buildLiveStats(rows, { now: NOW, capacity: 10, privacy: 'name' });
  assert.equal(name.events[0].name, 'Anna K.');
  assert.equal(JSON.stringify(name).includes('Kowalska'), false);
  const country = buildLiveStats(rows, { now: NOW, capacity: 10, privacy: 'country' });
  assert.equal(country.events.length, 2);
  assert.equal(country.events.every((e) => e.name === null && e.countryCode === 'PL'), true);
  assert.equal(JSON.stringify(country).includes('Anna'), false);
  const off = buildLiveStats(rows, { now: NOW, capacity: 10, privacy: 'off' });
  assert.deepEqual(off.events, []);
  assert.equal(off.taken, 2);
  assert.equal(off.paidRegistrations, 1);
  // tylko dozwolone klucze w zdarzeniu
  assert.deepEqual(Object.keys(name.events[0]).sort(), ['at', 'countryCode', 'id', 'name', 'paid', 'people', 'type']);
});

test('buildLiveStats: najwyżej 20 zdarzeń, najnowsze pierwsze; okno 10 minut', () => {
  const rows = Array.from({ length: 30 }, (_, i) => row(`x${i}`, i, 1));
  const s = buildLiveStats(rows, { now: NOW, capacity: 200, privacy: 'name' });
  assert.equal(s.events.length, 20);
  assert.equal(s.events[0].id, 'r-x0');
  assert.equal(s.recentRegistrations, 11); // 0..10 min
  assert.equal(buildLiveStats(rows, { now: NOW, capacity: 200, privacy: 'name', limit: 5 }).events.length, 5);
  assert.equal(buildLiveStats([row('z', 11, 1)], { now: NOW, privacy: 'name' }).recentRegistrations, 0);
});

test('livePhase: przed startem / otwarte / zamknięte', () => {
  const opensAt = '2027-01-16T09:00:00Z';
  assert.equal(livePhase({ status: 'OPEN', opensAt, now: Date.parse(opensAt) - 1 }), 'before');
  assert.equal(livePhase({ status: 'OPEN', opensAt, now: Date.parse(opensAt) }), 'open');
  assert.equal(livePhase({ status: 'OPEN', opensAt: null, now: NOW }), 'open');
  assert.equal(livePhase({ status: 'CLOSED', opensAt, now: NOW }), 'closed');
  assert.equal(livePhase({ status: 'DRAFT', opensAt, now: Date.parse(opensAt) - 1 }), 'closed');
});

test('liveAgo i livePeopleLabel', () => {
  assert.equal(liveAgo(-5000, 'en'), 'just now');
  assert.equal(liveAgo(59_000, 'pl'), 'przed chwilą');
  assert.equal(liveAgo(60_000, 'en'), '1 min ago');
  assert.equal(liveAgo(59 * 60_000, 'pl'), '59 min temu');
  assert.equal(liveAgo(2 * 3600_000, 'pl'), '2 godz. temu');
  assert.equal(liveAgo(2 * 3600_000, 'en'), '2 h ago');
  assert.equal(liveAgo(24 * 3600_000, 'pl'), '1 dzień temu');
  assert.equal(liveAgo(72 * 3600_000, 'en'), '3 d ago');
  assert.deepEqual([1, 2, 4, 5, 12, 14, 22, 25].map((n) => livePeopleLabel(n, 'pl')),
    ['1 osoba', '2 osoby', '4 osoby', '5 osób', '12 osób', '14 osób', '22 osoby', '25 osób']);
  assert.deepEqual([1, 2].map((n) => livePeopleLabel(n)), ['1 person', '2 people']);
});

test('liveRooms: tylko typy z limitem, pula publiczna, wyprzedane', () => {
  const rooms = [
    { id: 'place', name: { pl: 'Miejsce w pokoju', en: 'Bed in a room' } },
    { id: 'cabin', name: 'Domek na wyłączność', stock: 5, reserved: 1 },
    { id: 'single', name: 'Pokój jednoosobowy', stock: 3 },
  ];
  const out = liveRooms(rooms, { cabin: 2, single: 0 });
  assert.deepEqual(out.map((r) => [r.id, r.left, r.total, r.soldOut]), [['cabin', 2, 4, false], ['single', 0, 3, true]]);
  assert.deepEqual(liveRooms(rooms, {}), []);
  assert.deepEqual(liveRooms(null, {}), []);
});
