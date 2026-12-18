import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchParticipants, orderAfterSave, remapRoomIndexes } from './participants.ts';
import { matchPreviousDeclarations } from './declarations.ts';

const P = (id: string, firstName: string, lastName = 'Kowalski') => ({ id, firstName, lastName });
const FAMILY = [P('a', 'Jan'), P('b', 'Anna'), P('c', 'Ola'), P('d', 'Staś')];

test('jawne id: zmiana imienia, usunięcie osoby, dodanie nowej', () => {
  const m = matchParticipants(FAMILY, [
    { id: 'a', firstName: 'Janusz', lastName: 'Kowalski' }, // poprawione imię
    { id: 'c', firstName: 'Ola', lastName: 'Kowalska' },
    { firstName: 'Zosia', lastName: 'Kowalska' }, // nowa
    { id: 'd', firstName: 'Staś', lastName: 'Kowalski' },
  ]);
  assert.deepEqual(m, [0, 2, null, 3]); // Anna (b) usunięta
  assert.deepEqual(orderAfterSave(m), [0, 1, 3, 2]); // nowa osoba trafia na koniec w bazie
});

test('bez id (Personal OS, zaproszenia): pozycja + nazwisko, potem nazwisko, potem pozycja', () => {
  // zamiana kolejności — dopasowanie po nazwisku
  assert.deepEqual(matchParticipants(FAMILY, [P('', 'Anna'), P('', 'Jan'), P('', 'Ola'), P('', 'Staś')].map(({ firstName, lastName }) => ({ firstName, lastName }))), [1, 0, 2, 3]);
  // literówka przy tej samej liczbie osób → ta sama pozycja
  assert.deepEqual(matchParticipants(FAMILY, [{ firstName: 'Jan' }, { firstName: 'Ana', lastName: 'Kowalski' }, { firstName: 'Ola', lastName: 'Kowalski' }, { firstName: 'Staś', lastName: 'Kowalski' }]).slice(1, 2), [1]);
  // literówka przy innej liczbie osób → nowa osoba
  assert.deepEqual(matchParticipants(FAMILY, [{ firstName: 'Jan', lastName: 'Kowalski' }, { firstName: 'Ana', lastName: 'Kowalski' }]), [0, null]);
  // obce id = osoba nowa, nawet przy tej samej liczbie osób
  assert.deepEqual(matchParticipants([P('a', 'Jan')], [{ id: 'zzz', firstName: 'Piotr' }]), [null]);
  // to samo id dwa razy → drugie wystąpienie nie dostaje tej samej osoby
  assert.deepEqual(matchParticipants([P('a', 'Jan')], [{ id: 'a', firstName: 'Jan', lastName: 'Kowalski' }, { id: 'a', firstName: 'Jan', lastName: 'Kowalski' }]), [0, null]);
  assert.deepEqual(matchParticipants([], [{ firstName: 'X' }]), [null]);
});

test('bez id daje to samo dopasowanie co dotychczasowe przenoszenie deklaracji', () => {
  const prev = FAMILY.map((p, i) => ({ ...p, declarations: `d${i}` }));
  const cases = [
    [P('', 'Staś'), P('', 'Jan'), P('', 'Ola')],
    [P('', 'Jan'), P('', 'Anna'), P('', 'Ola'), P('', 'Staś'), P('', 'Zosia')],
    [P('', 'Jan'), P('', 'Ana'), P('', 'Ola'), P('', 'Staś')],
  ].map((c) => c.map(({ firstName, lastName }) => ({ firstName, lastName })));
  for (const next of cases) {
    const viaDecl = matchPreviousDeclarations(prev, next);
    const viaMatch = matchParticipants(prev, next).map((j) => (j === null ? null : prev[j].declarations));
    assert.deepEqual(viaMatch, viaDecl);
  }
});

test('pokoje: indeksy przeliczone na kolejność po zapisie', () => {
  const m = [0, 2, null, 3];
  const pos = orderAfterSave(m); // [0, 1, 3, 2]
  assert.deepEqual(remapRoomIndexes([{ roomId: 'r1', participantIndexes: [0, 2] }, { roomId: 'r2', participantIndexes: [1, 3, 9] }], pos), [
    { roomId: 'r1', participantIndexes: [0, 3] },
    { roomId: 'r2', participantIndexes: [1, 2] },
  ]);
  // brak zmian w składzie → indeksy bez zmian
  assert.deepEqual(orderAfterSave([0, 1, 2]), [0, 1, 2]);
});
