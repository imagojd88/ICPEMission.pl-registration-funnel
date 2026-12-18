import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  capacityDecision, capacityLabel, capacityState, cleanInviteHours, cleanSpotJoin, eventCapacityState, eventFullMessage, inviteExpiry,
  overLimitBy, reservedSpots, sortSpotEntries, spotEntryOnList, spotEntryPeople, spotEntryState, spotHolding, spotInviteMail,
  spotJoinedMail, spotMailLang, spotPeople, spotWaitlistCsv, unpaidHolders, waitingCount, type SpotEntryRow,
  SPOT_PRIORITY_HOURS_DEFAULT, cleanPriorityHours, priorityEnabled, priorityLabel, priorityNotifiedCount, priorityOnRelease,
  priorityRecipients, priorityWindow, publicCapacityState, spotPriorityMail,
} from './capacity.ts';
import { landingCta } from './landing.ts';
import { buildLiveStats, liveCapacityNote, type LiveRegRow } from './liveScreen.ts';
import { buildAlerts } from './dashboard.ts';

const NOW = Date.parse('2027-01-16T10:30:00Z');
const H = 3_600_000;

test('capacity: definicja „trzyma miejsce” i liczba osób jak w takenSpots', () => {
  assert.equal(spotHolding('PENDING_PAYMENT'), true);
  assert.equal(spotHolding('AWAITING_TRANSFER'), true);
  assert.equal(spotHolding('CONFIRMED'), true);
  assert.equal(spotHolding('CANCELLED'), false);
  assert.equal(spotHolding('WAITLIST'), false);
  assert.equal(spotPeople(0), 1);
  assert.equal(spotPeople(5), 5);
});

test('capacity: limit miękki — rezerwacje się nie liczą, decyzja zawsze „mieści się”', () => {
  const s = capacityState({ capacity: 200, hardCapacity: false, taken: 230, reserved: 9 });
  assert.deepEqual(s, { limited: true, hard: false, capacity: 200, taken: 230, reserved: 0, free: 0, over: 30, full: true });
  assert.deepEqual(capacityDecision(s, 50), { ok: true });
  assert.equal(overLimitBy(s, 5), 0);
  const none = capacityState({ capacity: null, hardCapacity: true, taken: 12 });
  assert.equal(none.hard, false);
  assert.equal(none.free, null);
  assert.deepEqual(capacityDecision(none, 99), { ok: true });
});

test('capacity: twardy limit — wolne = limit − zajęte − zarezerwowane dla zaproszonych', () => {
  const s = capacityState({ capacity: 200, hardCapacity: true, taken: 192, reserved: 5 });
  assert.equal(s.free, 3);
  assert.equal(s.full, false);
  assert.deepEqual(capacityDecision(s, 3), { ok: true });
  assert.deepEqual(capacityDecision(s, 5), { ok: false, reason: 'too_many', available: 3, requested: 5 });
  const full = capacityState({ capacity: 200, hardCapacity: true, taken: 195, reserved: 5 });
  assert.equal(full.full, true);
  assert.deepEqual(capacityDecision(full, 1), { ok: false, reason: 'full', available: 0, requested: 1 });
  // przekroczenie przez admina: wolne nie schodzi poniżej zera
  const over = capacityState({ capacity: 200, hardCapacity: true, taken: 203, reserved: 0 });
  assert.equal(over.free, 0);
  assert.equal(over.over, 3);
});

test('capacity: zaproszony mieści się w SWOJEJ rezerwacji, także przy komplecie; ponad nią tylko o wolne miejsca', () => {
  // 195 zajętych + 5 zarezerwowanych dla tego gościa. Stan liczony BEZ jego rezerwacji (reserved = rezerwacje innych = 0),
  // więc „wolne 5” to właśnie jego miejsca — rezerwacja nie może być policzona drugi raz.
  const s = capacityState({ capacity: 200, hardCapacity: true, taken: 195, reserved: 0 });
  assert.deepEqual(capacityDecision(s, 5, 5), { ok: true });
  assert.deepEqual(capacityDecision(s, 4, 5), { ok: true });
  assert.deepEqual(capacityDecision(s, 6, 5), { ok: false, reason: 'too_many', available: 5, requested: 6 });
  // rezerwacja 4 + 2 dodatkowe wolne miejsca (194 zajęte): mieści się 6, nie mieści 7
  const tight = capacityState({ capacity: 200, hardCapacity: true, taken: 194, reserved: 0 });
  assert.deepEqual(capacityDecision(tight, 6, 4), { ok: true });
  assert.deepEqual(capacityDecision(tight, 7, 4), { ok: false, reason: 'too_many', available: 6, requested: 7 });
  // inni zaproszeni też mają rezerwacje (3): 194 + 3 → wolne 3, ale własna rezerwacja 4 jest gwarantowana
  const others = capacityState({ capacity: 200, hardCapacity: true, taken: 194, reserved: 3 });
  assert.deepEqual(capacityDecision(others, 4, 4), { ok: true });
  assert.deepEqual(capacityDecision(others, 5, 4), { ok: false, reason: 'too_many', available: 4, requested: 5 });
  // admin przekroczył limit w międzyczasie — rezerwacja gościa nadal jest jego
  const over = capacityState({ capacity: 200, hardCapacity: true, taken: 203, reserved: 0 });
  assert.deepEqual(capacityDecision(over, 2, 2), { ok: true });
  assert.deepEqual(capacityDecision(over, 3, 2), { ok: false, reason: 'too_many', available: 2, requested: 3 });
});

test('capacity: „to przekroczy limit o N” i znacznik stanu', () => {
  const s = capacityState({ capacity: 200, hardCapacity: true, taken: 197, reserved: 5 });
  assert.equal(overLimitBy(s, 0), 0);
  assert.equal(overLimitBy(s, 3), 5);
  assert.equal(capacityLabel(s), 'zajęte 197 / 200 + 5 zarezerwowanych dla zaproszonych · limit przekroczony o 2');
  const ok = capacityState({ capacity: 200, hardCapacity: true, taken: 190, reserved: 1 });
  assert.equal(overLimitBy(ok, 9), 0);
  assert.equal(overLimitBy(ok, 10), 1);
  assert.equal(capacityLabel(ok), 'zajęte 190 / 200 + 1 zarezerwowane dla zaproszonych · wolne 9');
  assert.equal(capacityLabel(capacityState({ capacity: 50, hardCapacity: false, taken: 10 })), 'zajęte 10 / 50');
  assert.equal(eventCapacityState({ capacity: 10, hardCapacity: true, registeredCount: 7, spotsReserved: 2 }).free, 1);
  assert.equal(eventCapacityState(null).limited, false);
});

test('capacity: wygasanie zaproszeń bez automatu — stan wynika z terminu', () => {
  const invited = { status: 'INVITED', inviteExpiresAt: new Date(NOW + H).toISOString(), adults: 2, children: 3 };
  const expired = { status: 'INVITED', inviteExpiresAt: new Date(NOW - 1).toISOString(), adults: 2, children: 0 };
  const waiting = { status: 'WAITING', adults: 1, children: 0 };
  assert.equal(spotEntryState(invited, NOW), 'invited');
  assert.equal(spotEntryState(expired, NOW), 'expired');
  assert.equal(spotEntryState({ status: 'INVITED', inviteExpiresAt: null }, NOW), 'expired');
  assert.equal(spotEntryState(waiting, NOW), 'waiting');
  assert.equal(spotEntryState({ status: 'LEFT' }, NOW), 'left');
  assert.equal(spotEntryState({ status: 'REMOVED' }, NOW), 'removed');
  assert.equal(spotEntryState({ status: 'REGISTERED' }, NOW), 'registered');
  assert.equal(spotEntryOnList(expired, NOW), true);
  assert.equal(spotEntryOnList(invited, NOW), false);
  assert.equal(spotEntryPeople(invited), 5);
  assert.equal(spotEntryPeople({ adults: 0, children: 0 }), 1);
  const all = [invited, expired, waiting, { status: 'LEFT', adults: 4, children: 0 }];
  assert.equal(reservedSpots(all, NOW), 5);
  assert.equal(waitingCount(all, NOW), 2);
  // ta sama lista godzinę i sekundę później: rezerwacja zniknęła, wpis wrócił na listę
  assert.equal(reservedSpots(all, NOW + H + 1000), 0);
  assert.equal(waitingCount(all, NOW + H + 1000), 3);
});

test('capacity: czas ważności zaproszenia (domyślnie 72 h, zakres 1–720)', () => {
  assert.equal(cleanInviteHours(undefined), 72);
  assert.equal(cleanInviteHours(0), 72);
  assert.equal(cleanInviteHours('abc'), 72);
  assert.equal(cleanInviteHours(24), 24);
  assert.equal(cleanInviteHours(48.9), 48);
  assert.equal(cleanInviteHours(99999), 720);
  assert.equal(inviteExpiry(NOW, 72).getTime(), NOW + 72 * H);
  assert.equal(inviteExpiry(NOW, null).getTime(), NOW + 72 * H);
});

test('capacity: dane zapisu na listę — porządkowanie i błędy', () => {
  const ok = cleanSpotJoin({ firstName: ' Anna ', lastName: 'Kowalska', email: 'Anna@Example.PL ', countryCode: 'pl', adults: 2, children: 3, phone: ' 600 ', note: ' rodzina ', consent: true, locale: 'ko' });
  assert.deepEqual(ok, { ok: true, data: { firstName: 'Anna', lastName: 'Kowalska', email: 'anna@example.pl', countryCode: 'PL', adults: 2, children: 3, phone: '600', note: 'rodzina', locale: 'ko' } });
  const base = { firstName: 'A', lastName: 'B', email: 'a@b.pl', countryCode: 'PL', adults: 1, children: 0, consent: true };
  assert.deepEqual(cleanSpotJoin({ ...base, lastName: '' }), { ok: false, error: 'name' });
  assert.deepEqual(cleanSpotJoin({ ...base, email: 'zly' }), { ok: false, error: 'email' });
  assert.deepEqual(cleanSpotJoin({ ...base, countryCode: 'Polska' }), { ok: false, error: 'country' });
  assert.deepEqual(cleanSpotJoin({ ...base, adults: 0 }), { ok: false, error: 'people' });
  assert.deepEqual(cleanSpotJoin({ ...base, adults: 20, children: 20 }), { ok: false, error: 'people' });
  assert.deepEqual(cleanSpotJoin({ ...base, consent: false }), { ok: false, error: 'consent' });
  const admin = cleanSpotJoin({ ...base, consent: undefined, locale: 'xx' }, { requireConsent: false });
  assert.equal(admin.ok && admin.data.locale, 'pl');
  assert.equal(admin.ok && admin.data.phone, null);
});

const entry = (id: string, minAgo: number, extra: Partial<SpotEntryRow> = {}): SpotEntryRow => ({
  id, firstName: 'Jan', lastName: 'Nowak', email: `${id}@example.pl`, countryCode: 'PL', adults: 2, children: 0, status: 'WAITING',
  createdAt: new Date(NOW - minAgo * 60_000).toISOString(), ...extra,
});

test('capacity: kolejność w panelu i eksport CSV', () => {
  const list = [
    entry('c', 5),
    entry('a', 60),
    entry('x', 90, { status: 'LEFT' }),
    entry('b', 30, { status: 'INVITED', inviteExpiresAt: new Date(NOW + H).toISOString(), invitedAt: new Date(NOW).toISOString(), inviteCount: 1 }),
    entry('y', 10, { status: 'REGISTERED' }),
  ];
  assert.deepEqual(sortSpotEntries(list, NOW).map((e) => e.id), ['a', 'b', 'c', 'y', 'x']);
  const csv = spotWaitlistCsv([entry('a', 60, { note: 'uwaga; z "cudzysłowem"', firstName: '=SUM(A1)' })], NOW).split('\r\n');
  assert.equal(csv.length, 2);
  assert.match(csv[0], /^Lp\.;Zgłoszono;Stan;Imię;Nazwisko;E-mail;Telefon;Kraj;Osób;Dorośli;Dzieci;Uwaga/);
  assert.match(csv[1], /^1;2027-01-16T09:30:00\.000Z;czeka;'=SUM\(A1\);Nowak;a@example\.pl;;PL;2;2;0;"uwaga; z ""cudzysłowem""";/);
});

test('capacity: „trzymają miejsce bez zadatku od N dni”', () => {
  const D = 86_400_000;
  const regs = [
    { id: 'old', status: 'AWAITING_TRANSFER', createdAt: new Date(NOW - 9 * D).toISOString(), paid: 0, total: 1000, people: 4 },
    { id: 'new', status: 'PENDING_PAYMENT', createdAt: new Date(NOW - 1 * D - 5).toISOString(), paid: 0, total: 500, people: 0 },
    { id: 'paid', status: 'AWAITING_TRANSFER', createdAt: new Date(NOW - 30 * D).toISOString(), paid: 200, total: 1000, people: 2 },
    { id: 'free', status: 'AWAITING_TRANSFER', createdAt: new Date(NOW - 30 * D).toISOString(), paid: 0, total: 0, people: 2 },
    { id: 'conf', status: 'CONFIRMED', createdAt: new Date(NOW - 30 * D).toISOString(), paid: 0, total: 900, people: 2 },
    { id: 'canc', status: 'CANCELLED', createdAt: new Date(NOW - 30 * D).toISOString(), paid: 0, total: 900, people: 2 },
    { id: 'wl', status: 'WAITLIST', createdAt: new Date(NOW - 30 * D).toISOString(), paid: 0, total: 900, people: 2 },
  ];
  const all = unpaidHolders(regs, NOW);
  assert.deepEqual(all.map((h) => [h.reg.id, h.days, h.people]), [['old', 9, 4], ['new', 1, 1]]);
  assert.deepEqual(unpaidHolders(regs, NOW, 7).map((h) => h.reg.id), ['old']);
});

test('capacity: maile w 5 językach — bez numeru na liście, z ceną „z dnia rejestracji”', () => {
  assert.equal(spotMailLang('it'), 'it');
  assert.equal(spotMailLang('xx'), 'pl');
  assert.equal(spotMailLang(undefined), 'pl');
  for (const lang of ['pl', 'en', 'it', 'ko', 'zh'] as const) {
    const j = spotJoinedMail(lang, { firstName: 'Anna', eventTitle: 'United In Mission', adults: 2, children: 3, link: 'https://x/r/uim?wl=T' });
    const text = [j.subject, ...j.intro, ...j.outro].join('\n');
    assert.ok(j.subject.includes('United In Mission'), lang);
    assert.ok(text.includes('5') && text.includes('2') && text.includes('3'), lang);
    assert.equal(j.button.href, 'https://x/r/uim?wl=T');
    assert.ok(!/#\s?\d|nr \d|No\. \d|position \d/i.test(text), `${lang}: bez numeru na liście`);
    assert.ok(!text.includes('undefined') && !text.includes('${'), lang);
    const i = spotInviteMail(lang, { firstName: '', eventTitle: 'United In Mission', adults: 1, children: 0, until: '19.01.2027, 10:00', link: 'https://x/r/uim?wl=T', leaveLink: 'https://x/r/uim?wl=T&leave=1' });
    const itext = [i.subject, ...i.intro, ...i.outro].join('\n');
    assert.ok(itext.includes('19.01.2027, 10:00'), lang);
    assert.ok(itext.includes('https://x/r/uim?wl=T&leave=1'), lang);
    assert.ok(!itext.includes('undefined') && !itext.includes('${'), lang);
    assert.ok(eventFullMessage(lang, 3, 5).includes('3') && eventFullMessage(lang, 3, 5).includes('5'), lang);
    assert.ok(eventFullMessage(lang, 0, 2).length > 5, lang);
  }
  // cena z dnia rejestracji — zdanie obecne w zaproszeniu (PL / EN)
  const pl = spotInviteMail('pl', { firstName: 'A', eventTitle: 'E', adults: 1, children: 0, until: 'U', link: 'L', leaveLink: 'X' });
  assert.ok(pl.intro.some((l) => /w dniu rejestracji przez ten link, a nie w dniu zapisu na listę/.test(l)));
  const en = spotInviteMail('en', { firstName: 'A', eventTitle: 'E', adults: 1, children: 0, until: 'U', link: 'L', leaveLink: 'X' });
  assert.ok(en.intro.some((l) => /on the day you register through this link, not on the day you joined/.test(l)));
});

test('landingCta: twardy limit i komplet → lista oczekujących; miękki → jak dotąd', () => {
  const open = { status: 'OPEN', registrationOpensAt: '2027-01-16T09:00:00Z', now: NOW };
  // miękki limit: bez zmian (register + full)
  assert.deepEqual(landingCta({ ...open, capacity: 200, registeredCount: 200 }), { kind: 'register', full: true });
  assert.deepEqual(landingCta({ ...open, capacity: 200, registeredCount: 200, hardCapacity: false, spotsReserved: 9 }), { kind: 'register', full: true });
  assert.deepEqual(landingCta({ ...open, capacity: 200, registeredCount: 199 }), { kind: 'register', full: false });
  // twardy
  assert.deepEqual(landingCta({ ...open, capacity: 200, registeredCount: 199, hardCapacity: true }), { kind: 'register', full: false });
  assert.deepEqual(landingCta({ ...open, capacity: 200, registeredCount: 200, hardCapacity: true }), { kind: 'waitlist' });
  assert.deepEqual(landingCta({ ...open, capacity: 200, registeredCount: 197, hardCapacity: true, spotsReserved: 3 }), { kind: 'waitlist' });
  assert.deepEqual(landingCta({ ...open, capacity: 200, registeredCount: 197, hardCapacity: true, spotsReserved: 2 }), { kind: 'register', full: false });
  // brak limitu przy włączonym polu → zwykła rejestracja
  assert.deepEqual(landingCta({ ...open, capacity: null, registeredCount: 500, hardCapacity: true }), { kind: 'register', full: false });
  // przed startem i po zamknięciu pierwszeństwo ma dotychczasowa logika
  assert.equal(landingCta({ status: 'OPEN', registrationOpensAt: '2027-02-01T09:00:00Z', now: NOW, capacity: 1, registeredCount: 5, hardCapacity: true }).kind, 'countdown');
  assert.equal(landingCta({ status: 'CLOSED', capacity: 1, registeredCount: 5, hardCapacity: true }).kind, 'closed');
});

const row = (id: string, people: number, extra: Partial<LiveRegRow> = {}): LiveRegRow => ({
  id, status: 'AWAITING_TRANSFER', createdAt: new Date(NOW - 60_000).toISOString(), people, firstName: 'Anna', lastName: 'Kowalska', countryCode: 'PL', paidAt: null, ...extra,
});

test('ekran na żywo: miękki limit bez zmian; twardy — „Full — waiting list open” i sama liczba oczekujących', () => {
  const rows = [row('a', 4), row('b', 6)];
  const soft = buildLiveStats(rows, { now: NOW, capacity: 10, privacy: 'name' });
  assert.equal(soft.full, true);
  assert.equal(soft.hard, false);
  assert.equal(soft.reserved, 0);
  assert.equal(soft.waitlist, null);
  assert.equal(soft.left, 0);
  assert.equal(liveCapacityNote(soft, 'open'), 'soft_open');
  assert.equal(liveCapacityNote(soft, 'closed'), 'full_closed');
  // twardy: rezerwacje zaproszeń zmniejszają „zostało”
  const hard = buildLiveStats([row('a', 4), row('b', 3)], { now: NOW, capacity: 10, privacy: 'name', hardCapacity: true, reserved: 2, waitlistCount: 7 });
  assert.equal(hard.taken, 7);
  assert.equal(hard.left, 1);
  assert.equal(hard.full, false);
  assert.equal(hard.waitlist, 7);
  assert.equal(liveCapacityNote(hard, 'open'), 'none');
  const hardFull = buildLiveStats([row('a', 4), row('b', 3)], { now: NOW, capacity: 10, privacy: 'name', hardCapacity: true, reserved: 3, waitlistCount: 7 });
  assert.equal(hardFull.full, true);
  assert.equal(liveCapacityNote(hardFull, 'open'), 'hard_waitlist');
  // na ekran idą wyłącznie liczby: w wyniku nie ma żadnego pola z danymi osób z listy oczekujących
  assert.deepEqual(Object.keys(hardFull).sort(), ['capacity', 'countries', 'events', 'full', 'hard', 'left', 'paidRegistrations', 'recentRegistrations', 'registrations', 'reserved', 'taken', 'waitlist'].sort());
  assert.equal(typeof hardFull.waitlist, 'number');
  // pole wyboru włączone, ale event bez limitu → nic twardego
  const noCap = buildLiveStats(rows, { now: NOW, capacity: null, privacy: 'off', hardCapacity: true, reserved: 5, waitlistCount: 2 });
  assert.equal(noCap.hard, false);
  assert.equal(noCap.waitlist, null);
});

test('dashboard: alarm listy oczekujących (komplet miejsc) — wolne miejsca i ktoś czeka → ostrzeżenie', () => {
  const base = {
    overdueCount: 0, overdueAmount: 0, currency: 'PLN', staleAwaitingTransfer: 0, unassignedRooms: 0, daysToEvent: 100,
    waitlistRegistrations: 0, abandonedLeads: 0, soldOut: [], almostSoldOut: [], overCapacity: 0, pace: null, registrationOpen: true,
  };
  assert.deepEqual(buildAlerts(base), []);
  assert.deepEqual(buildAlerts({ ...base, spotWaitlist: { waiting: 0, free: 3, invited: 0 } }), []);
  const full = buildAlerts({ ...base, spotWaitlist: { waiting: 5, free: 0, invited: 1 } });
  assert.deepEqual(full.map((a) => [a.level, a.code, a.count]), [['info', 'spot_waitlist', 5]]);
  assert.equal(full[0].text, '5 wpisów na liście oczekujących (komplet miejsc)');
  const free = buildAlerts({ ...base, spotWaitlist: { waiting: 2, free: 3, invited: 0 } });
  assert.deepEqual(free.map((a) => [a.level, a.code]), [['warn', 'spot_waitlist_free']]);
  assert.match(free[0].text, /Wolne miejsca: 3, a na liście oczekujących \(komplet miejsc\) czekają 2 wpisy — zaproś do rejestracji/);
});

// ── Okno pierwszeństwa listy oczekujących (18.12.2026) ──────────────────────────────────────

const PH = 3_600_000;
const PNOW = Date.parse('2026-12-18T12:00:00Z');
const hardState = (taken: number, reserved = 0, capacity = 10) => capacityState({ capacity, hardCapacity: true, taken, reserved });

test('okno pierwszeństwa: godziny i opcja — domyślnie 12 h, zakres 1–168, opcja domyślnie włączona', () => {
  assert.equal(SPOT_PRIORITY_HOURS_DEFAULT, 12);
  assert.equal(cleanPriorityHours(undefined), 12);
  assert.equal(cleanPriorityHours('abc'), 12);
  assert.equal(cleanPriorityHours(0), 12);
  assert.equal(cleanPriorityHours(1), 1);
  assert.equal(cleanPriorityHours(24.9), 24);
  assert.equal(cleanPriorityHours(168), 168);
  assert.equal(cleanPriorityHours(500), 168);
  assert.equal(priorityEnabled(undefined), true);
  assert.equal(priorityEnabled(null), true);
  assert.equal(priorityEnabled(true), true);
  assert.equal(priorityEnabled(false), false);
});

test('okno pierwszeństwa: stan — czynne tylko przy twardym limicie, terminie w przyszłości, wolnych miejscach i czekających', () => {
  const until = new Date(PNOW + 12 * PH);
  const started = new Date(PNOW - PH);
  const w = priorityWindow({ state: hardState(8), waiting: 3, startedAt: started, until, now: PNOW });
  assert.equal(w.active, true);
  assert.equal(w.publicFree, 0);
  assert.equal(w.listFree, 2);
  assert.equal(w.until, until.toISOString());
  assert.equal(w.startedAt, started.toISOString());
  // publicznie: jak komplet (wolne doliczone do zarezerwowanych), suma się zgadza
  const pub = publicCapacityState(hardState(8), w);
  assert.deepEqual([pub.free, pub.full, pub.reserved, pub.taken, pub.capacity], [0, true, 2, 8, 10]);
  assert.equal(capacityDecision(pub, 1).ok, false);
  assert.equal(capacityDecision(hardState(8), 2).ok, true); // osoba z listy: cała pula
  assert.deepEqual(capacityDecision(hardState(8), 3), { ok: false, reason: 'too_many', available: 2, requested: 3 }); // grupa za duża
  // termin minął → publicznie dostępne
  const after = priorityWindow({ state: hardState(8), waiting: 3, startedAt: started, until, now: PNOW + 12 * PH });
  assert.deepEqual([after.active, after.publicFree, after.listFree, after.until], [false, 2, 2, null]);
  assert.equal(publicCapacityState(hardState(8), after).free, 2);
  // nikt nie czeka → okno kończy się wcześniej
  assert.equal(priorityWindow({ state: hardState(8), waiting: 0, until, now: PNOW }).active, false);
  assert.equal(priorityWindow({ state: hardState(8), waiting: 0, until, now: PNOW }).publicFree, 2);
  // brak wolnych miejsc → okno kończy się wcześniej
  assert.equal(priorityWindow({ state: hardState(10), waiting: 4, until, now: PNOW }).active, false);
  // rezerwacje imienne nie wchodzą do puli
  const withInv = priorityWindow({ state: hardState(6, 3), waiting: 2, until, now: PNOW });
  assert.deepEqual([withInv.active, withInv.listFree], [true, 1]);
  assert.equal(priorityWindow({ state: hardState(7, 3), waiting: 2, until, now: PNOW }).active, false);
  // brak znacznika → nic
  assert.equal(priorityWindow({ state: hardState(8), waiting: 3, until: null, now: PNOW }).active, false);
  // limit miękki / bez limitu: nigdy czynne, wolne jak dotąd
  const soft = capacityState({ capacity: 10, hardCapacity: false, taken: 8 });
  const ws = priorityWindow({ state: soft, waiting: 3, until, now: PNOW });
  assert.deepEqual([ws.active, ws.publicFree, ws.listFree], [false, 2, 0]);
  assert.equal(publicCapacityState(soft, ws), soft);
  const none = capacityState({ capacity: null, taken: 8 });
  const wn = priorityWindow({ state: none, waiting: 3, until, now: PNOW });
  assert.deepEqual([wn.active, wn.publicFree], [false, null]);
  assert.equal(publicCapacityState(none, wn), none);
});

test('okno pierwszeństwa: decyzja po zwolnieniu miejsca', () => {
  const base = { hard: true, enabled: true, hours: 12, now: PNOW };
  // zwolnienie + ktoś czeka → nowe okno teraz + 12 h
  const o = priorityOnRelease({ ...base, before: { free: 0, waiting: 3 }, after: { free: 1, waiting: 3 } });
  assert.equal(o.kind, 'open');
  if (o.kind === 'open') {
    assert.equal(o.startedAt.getTime(), PNOW);
    assert.equal(o.until.getTime(), PNOW + 12 * PH);
  }
  // godziny z ustawień (i wartość spoza zakresu → 12)
  const o5 = priorityOnRelease({ ...base, hours: 5, before: { free: 0, waiting: 1 }, after: { free: 2, waiting: 1 } });
  assert.equal(o5.kind === 'open' && o5.until.getTime(), PNOW + 5 * PH);
  const oBad = priorityOnRelease({ ...base, hours: -3, before: { free: 0, waiting: 1 }, after: { free: 2, waiting: 1 } });
  assert.equal(oBad.kind === 'open' && oBad.until.getTime(), PNOW + 12 * PH);
  // nikt nie czeka / brak wolnych / nic się nie zwolniło → nic
  assert.deepEqual(priorityOnRelease({ ...base, before: { free: 0, waiting: 0 }, after: { free: 1, waiting: 0 } }), { kind: 'none' });
  assert.deepEqual(priorityOnRelease({ ...base, before: { free: 0, waiting: 2 }, after: { free: 0, waiting: 2 } }), { kind: 'none' });
  assert.deepEqual(priorityOnRelease({ ...base, before: { free: 2, waiting: 2 }, after: { free: 2, waiting: 2 } }), { kind: 'none' });
  assert.deepEqual(priorityOnRelease({ ...base, before: { free: 3, waiting: 2 }, after: { free: 2, waiting: 2 } }), { kind: 'none' });
  // opcja wyłączona albo limit miękki → nic (zachowanie jak przed zmianą)
  assert.deepEqual(priorityOnRelease({ ...base, enabled: false, before: { free: 0, waiting: 3 }, after: { free: 1, waiting: 3 } }), { kind: 'none' });
  assert.deepEqual(priorityOnRelease({ ...base, hard: false, before: { free: 0, waiting: 3 }, after: { free: 1, waiting: 3 } }), { kind: 'none' });
  // kolejne zwolnienie w trakcie czynnego okna → ten sam termin (bez przedłużania i skracania)
  const started = new Date(PNOW - 2 * PH);
  const until = new Date(PNOW + 10 * PH);
  const k = priorityOnRelease({ ...base, before: { free: 1, waiting: 3 }, after: { free: 2, waiting: 3 }, startedAt: started, until });
  assert.deepEqual(k, { kind: 'keep', startedAt: started, until });
  // termin jeszcze nie minął, ale okno skończyło się wcześniej (brak wolnych) → NOWE okno i nowy mail do wszystkich
  const again = priorityOnRelease({ ...base, before: { free: 0, waiting: 3 }, after: { free: 1, waiting: 3 }, startedAt: started, until });
  assert.equal(again.kind, 'open');
  assert.equal(again.kind === 'open' && again.until.getTime(), PNOW + 12 * PH);
  // termin minął (miejsca były już publiczne), kolejne zwolnienie → nowe okno
  const late = priorityOnRelease({ ...base, before: { free: 1, waiting: 3 }, after: { free: 2, waiting: 3 }, startedAt: started, until: new Date(PNOW - 1) });
  assert.equal(late.kind, 'open');
  // ręczne „Powiadom listę teraz”: bez zwolnienia i przy wyłączonej opcji — nowe okno; nadal wymaga wolnych miejsc i czekających
  const f = priorityOnRelease({ ...base, enabled: false, force: true, before: { free: 2, waiting: 3 }, after: { free: 2, waiting: 3 } });
  assert.equal(f.kind, 'open');
  assert.deepEqual(priorityOnRelease({ ...base, force: true, before: { free: 0, waiting: 3 }, after: { free: 0, waiting: 3 } }), { kind: 'none' });
  assert.deepEqual(priorityOnRelease({ ...base, force: true, before: { free: 2, waiting: 0 }, after: { free: 2, waiting: 0 } }), { kind: 'none' });
  assert.deepEqual(priorityOnRelease({ ...base, hard: false, force: true, before: { free: 2, waiting: 3 }, after: { free: 2, waiting: 3 } }), { kind: 'none' });
});

test('okno pierwszeństwa: kto dostaje mail — wszyscy czekający, bez powtórki w tym samym oknie', () => {
  const start = new Date(PNOW);
  const e = (id: string, over: Record<string, unknown> = {}) => ({ id, status: 'WAITING', adults: 1, children: 0, createdAt: new Date(PNOW - Number(id) * PH), inviteExpiresAt: null, priorityNotifiedAt: null, ...over });
  const entries = [
    e('1'),
    e('5'), // najstarszy
    e('2', { status: 'INVITED', inviteExpiresAt: new Date(PNOW + 5 * PH) }), // ważne zaproszenie imienne — ma rezerwację, bez maila
    e('3', { status: 'INVITED', inviteExpiresAt: new Date(PNOW - PH) }), // zaproszenie wygasło — czeka
    e('4', { status: 'LEFT' }),
    e('6', { status: 'REGISTERED' }),
    e('7', { priorityNotifiedAt: new Date(PNOW - 30 * PH) }), // powiadomiony w POPRZEDNIM oknie — dostaje znowu
  ];
  assert.deepEqual(priorityRecipients(entries, start, PNOW).map((x) => x.id), ['7', '5', '3', '1']);
  // po wysyłce (znacznik = początek okna albo później) nikt nie dostaje drugi raz
  const sent = entries.map((x) => ({ ...x, priorityNotifiedAt: x.status === 'WAITING' || x.id === '3' ? new Date(PNOW) : x.priorityNotifiedAt }));
  assert.deepEqual(priorityRecipients(sent, start, PNOW + PH), []);
  assert.equal(priorityNotifiedCount(sent, start, PNOW + PH), 4);
  // osoba dopisana w trakcie okna (bez znacznika) — tylko ona
  const withNew = [...sent, e('0', { createdAt: new Date(PNOW + PH / 2) })];
  assert.deepEqual(priorityRecipients(withNew, start, PNOW + PH).map((x) => x.id), ['0']);
  // nowe okno (późniejszy początek) → znowu wszyscy czekający
  // (5: do czterech czekających dochodzi wpis '2', którego zaproszenie imienne do tego czasu wygasło)
  assert.equal(priorityRecipients(sent, new Date(PNOW + 20 * PH), PNOW + 20 * PH).length, 5);
  assert.equal(priorityNotifiedCount(sent, null, PNOW), 0);
});

test('okno pierwszeństwa: etykieta panelu', () => {
  const w = priorityWindow({ state: hardState(8), waiting: 5, startedAt: new Date(PNOW), until: new Date('2026-12-19T07:15:00Z'), now: PNOW });
  assert.equal(priorityLabel(w, 5), 'Okno pierwszeństwa listy do 19.12, 08:15 — wolne 2, powiadomiono 5 osób');
  assert.match(priorityLabel(w, 1), /powiadomiono 1 osobę$/);
  assert.match(priorityLabel(w, 2), /powiadomiono 2 osoby$/);
  assert.match(priorityLabel(w, 12), /powiadomiono 12 osób$/);
  assert.match(priorityLabel(w, 23), /powiadomiono 23 osoby$/);
  assert.match(priorityLabel(w, 0), /powiadomiono 0 osób$/);
  assert.equal(priorityLabel(priorityWindow({ state: hardState(10), waiting: 5, until: new Date(PNOW + PH), now: PNOW }), 5), '');
});

test('okno pierwszeństwa: mail „Zwolniły się miejsca” — 5 języków, bez rezerwacji, termin, linki', () => {
  for (const lang of ['pl', 'en', 'it', 'ko', 'zh'] as const) {
    const m = spotPriorityMail(lang, { firstName: 'Anna', eventTitle: 'United In Mission', adults: 2, children: 1, places: 4, until: 'U-N-T-I-L', link: 'https://x/r/uim?wl=T&go=1', leaveLink: 'https://x/r/uim?wl=T&leave=1' });
    const body = [...m.intro, ...m.outro].join('\n');
    assert.match(m.subject, /United In Mission/);
    assert.match(body, /4/);
    assert.match(body, /3/); // liczba osób wpisu
    assert.match(body, /U-N-T-I-L/);
    assert.equal(m.button.href, 'https://x/r/uim?wl=T&go=1');
    assert.match(body, /wl=T&leave=1/);
    assert.ok(m.intro.length >= 8, lang);
  }
  const pl = spotPriorityMail('pl', { firstName: '', eventTitle: 'E', adults: 1, children: 0, places: 1, until: 'U', link: 'L', leaveLink: 'X' });
  const text = pl.intro.join(' ');
  assert.match(text, /To nie jest rezerwacja/);
  assert.match(text, /czas polski/);
  assert.match(text, /dostępne dla wszystkich/);
  assert.match(text, /cała grupa musi zmieścić się/);
  assert.equal(pl.outro.slice(-2).join('|'), 'Szczęść Boże,|ICPE Mission Polska');
  // nieznany język → polski (jak pozostałe maile listy)
  assert.equal(spotPriorityMail('xx', { firstName: '', eventTitle: 'E', adults: 1, children: 0, places: 1, until: 'U', link: 'L', leaveLink: 'X' }).subject, pl.subject);
});

test('okno pierwszeństwa: mail o zapisie na listę — dopisek o wolnych miejscach tylko w trakcie okna', () => {
  const d = { firstName: 'A', eventTitle: 'E', adults: 1, children: 0, link: 'L' };
  const plain = spotJoinedMail('pl', d);
  const same = spotJoinedMail('pl', { ...d, priority: null });
  assert.deepEqual(same, plain); // bez okna: treść identyczna jak przed zmianą
  assert.deepEqual(spotJoinedMail('pl', { ...d, priority: { places: 0, until: 'U' } }), plain);
  for (const lang of ['pl', 'en', 'it', 'ko', 'zh'] as const) {
    const base = spotJoinedMail(lang, d);
    const withP = spotJoinedMail(lang, { ...d, priority: { places: 2, until: 'UNTIL-X' } });
    assert.equal(withP.intro.length, base.intro.length + 2);
    assert.match(withP.intro.join(' '), /UNTIL-X/);
  }
});

test('dashboard: w trakcie okna pierwszeństwa alarm jest informacją, nie zadaniem', () => {
  const base = {
    overdueCount: 0, overdueAmount: 0, currency: 'PLN', staleAwaitingTransfer: 0, unassignedRooms: 0, daysToEvent: 100,
    waitlistRegistrations: 0, abandonedLeads: 0, soldOut: [], almostSoldOut: [], overCapacity: 0, pace: null, registrationOpen: true,
  };
  const a = buildAlerts({ ...base, spotWaitlist: { waiting: 2, free: 3, invited: 0, priorityLabel: 'Okno pierwszeństwa listy do 19.12, 08:15 — wolne 3, powiadomiono 2 osób' } });
  assert.deepEqual(a.map((x) => [x.level, x.code, x.count]), [['info', 'spot_waitlist_priority', 2]]);
  assert.match(a[0].text, /^Okno pierwszeństwa listy do/);
  // bez okna: ostrzeżenie jak dotąd
  assert.equal(buildAlerts({ ...base, spotWaitlist: { waiting: 2, free: 3, invited: 0, priorityLabel: null } })[0].code, 'spot_waitlist_free');
});
