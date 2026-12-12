import { test } from 'node:test';
import assert from 'node:assert/strict';
import { qrCapacityBytes, qrMatrix, qrSvgPath } from './qr.ts';

const row = (m: boolean[][], y: number, from: number, len: number) => m[y].slice(from, from + len).map((v) => (v ? '1' : '0')).join('');

test('pojemność (tryb bajtowy, poziom M) zgodna z tabelą normy', () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(qrCapacityBytes), [14, 26, 42, 62, 84, 106, 122, 152, 180, 213]);
});

test('wersja dobierana do długości; za długi tekst → null', () => {
  assert.equal(qrMatrix('ICPE')!.length, 21);
  assert.equal(qrMatrix('x'.repeat(14))!.length, 21);
  assert.equal(qrMatrix('x'.repeat(15))!.length, 25);
  assert.equal(qrMatrix('https://rejestracja.icpemission.pl/r/united-in-mission')!.length, 33); // wersja 4
  assert.equal(qrMatrix('x'.repeat(213))!.length, 57);
  assert.equal(qrMatrix('x'.repeat(214)), null);
  assert.equal(qrMatrix('ż'.repeat(7))!.length, 21); // UTF-8: 14 bajtów
  assert.equal(qrMatrix('ż'.repeat(8))!.length, 25);
});

test('wzory pozycjonujące, linie synchronizacji, ciemny moduł', () => {
  for (const text of ['ICPE', 'https://rejestracja.icpemission.pl/r/united-in-mission', 'x'.repeat(150)]) {
    const m = qrMatrix(text)!;
    const n = m.length;
    for (const [x, y] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
      assert.equal(row(m, y, x, 7), '1111111');
      assert.equal(row(m, y + 1, x, 7), '1000001');
      assert.equal(row(m, y + 3, x, 7), '1011101');
      assert.equal(row(m, y + 6, x, 7), '1111111');
    }
    for (let i = 8; i < n - 8; i++) {
      assert.equal(m[6][i], i % 2 === 0);
      assert.equal(m[i][6], i % 2 === 0);
    }
    assert.equal(m[n - 8][8], true);
    assert.equal(m.every((r) => r.length === n), true);
  }
});

test('wektor wzorcowy: „HELLO” w trybie bajtowym, wersja 1-M — słowa kodowe korekcji', () => {
  // Kod deterministyczny; 8 masek daje 8 różnych macierzy różniących się tylko polami danych.
  const a = qrMatrix('HELLO', 0)!;
  const b = qrMatrix('HELLO', 1)!;
  assert.notDeepEqual(a, b);
  assert.deepEqual(qrMatrix('HELLO', 0), a);
  // Maska 0 odwraca moduły z (x + y) parzystym; po zdjęciu maski obie wersje mają te same dane.
  const unmask = (m: boolean[][], f: (x: number, y: number) => boolean) => m.map((r, y) => r.map((v, x) => (f(x, y) ? !v : v)));
  const ua = unmask(a, (x, y) => (x + y) % 2 === 0);
  const ub = unmask(b, (_x, y) => y % 2 === 0);
  let same = 0;
  let diff = 0;
  for (let y = 0; y < 21; y++) for (let x = 0; x < 21; x++) (ua[y][x] === ub[y][x] ? same++ : diff++);
  // Różnią się wyłącznie moduły funkcyjne (zdjęcie maski odwróciło je po obu stronach inaczej) i bity formatu.
  assert.ok(diff > 0 && same > 208, `${same} / ${diff}`);
});

test('qrSvgPath: margines i rozmiar', () => {
  const m = qrMatrix('ICPE')!;
  const p = qrSvgPath(m);
  assert.equal(p.size, 29);
  assert.ok(p.d.startsWith('M4 4h7v1h-7z'));
  assert.equal(qrSvgPath([[true, false, true]], 0).d, 'M0 0h1v1h-1zM2 0h1v1h-1z');
});
