/**
 * Test szyfrowania paszportów Karty Uczestnika. Uruchomienie:
 *   node --experimental-strip-types --test api/test/card-crypto.test.ts
 * Klucze w teście są losowe i fikcyjne.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { parseCardKey, cardKeyFromEnv, encryptCardValue, decryptCardValue, generateCardKey, CardCryptoError } from '../src/card/card-crypto.ts';

test('klucz: base64, hex, błędy', () => {
  const raw = randomBytes(32);
  assert.deepEqual(parseCardKey(raw.toString('base64')), raw);
  assert.deepEqual(parseCardKey(raw.toString('base64url')), raw);
  assert.deepEqual(parseCardKey(raw.toString('hex')), raw);
  assert.throws(() => parseCardKey(''), (e: unknown) => e instanceof CardCryptoError && e.code === 'NO_KEY');
  assert.throws(() => parseCardKey(randomBytes(16).toString('base64')), (e: unknown) => e instanceof CardCryptoError && e.code === 'BAD_KEY');
  assert.equal(cardKeyFromEnv({}), null);
  assert.equal(parseCardKey(generateCardKey()).length, 32);
});

test('szyfrowanie: wynik inny za każdym razem, odczyt tylko z tym samym kluczem i uczestnikiem', () => {
  const key = randomBytes(32);
  const a = encryptCardValue('M12345678', key, 'p1');
  const b = encryptCardValue('M12345678', key, 'p1');
  assert.notEqual(a, b); // losowy IV
  assert.match(a, /^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
  assert.equal(a.includes('M12345678'), false);
  assert.equal(decryptCardValue(a, key, 'p1'), 'M12345678');
  // inny uczestnik (przeniesiony szyfrogram) → błąd
  assert.throws(() => decryptCardValue(a, key, 'p2'), (e: unknown) => e instanceof CardCryptoError && e.code === 'DECRYPT_FAILED');
  // inny klucz → błąd
  assert.throws(() => decryptCardValue(a, randomBytes(32), 'p1'), (e: unknown) => e instanceof CardCryptoError && e.code === 'DECRYPT_FAILED');
  // zmieniony szyfrogram → błąd
  const parts = a.split('.');
  parts[2] = parts[2].slice(0, -2) + (parts[2].endsWith('AA') ? 'BB' : 'AA');
  assert.throws(() => decryptCardValue(parts.join('.'), key, 'p1'));
  assert.throws(() => decryptCardValue('jawny-numer', key, 'p1'), (e: unknown) => e instanceof CardCryptoError && e.code === 'BAD_FORMAT');
});
