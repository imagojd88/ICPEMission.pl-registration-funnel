/**
 * Szyfrowanie numerów paszportów w Karcie Uczestnika (docs/24-plan-karta-uczestnika.md, sekcja 8).
 *
 * AES-256-GCM z `node:crypto` (bez nowych bibliotek). Klucz: zmienna `CARD_DATA_KEY` na Render (`icpe-api`),
 * 32 bajty zapisane jako base64 albo 64 znaki hex. UTRATA KLUCZA = utrata numerów (goście wpisują ponownie) —
 * kopia klucza poza Renderem (menedżer haseł).
 *
 * Format zapisu: `v1.<iv>.<szyfrogram>.<tag>` (base64url). `v1` pozwala później zmienić klucz: nowy klucz
 * dostaje `v2`, a stary zostaje w `CARD_DATA_KEY_V1` do czasu ponownego zaszyfrowania.
 * Dodatkowe dane uwierzytelniające (AAD) = id uczestnika: szyfrogram przeniesiony do innego wiersza nie da się odczytać.
 *
 * Plik bez zależności od Nest — testowany `node --experimental-strip-types --test api/test/card-crypto.test.ts`.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALG = 'aes-256-gcm';
const VERSION = 'v1';

export type CardCryptoErrorCode = 'NO_KEY' | 'BAD_KEY' | 'BAD_FORMAT' | 'DECRYPT_FAILED';

export class CardCryptoError extends Error {
  readonly code: CardCryptoErrorCode;
  constructor(code: CardCryptoErrorCode, message: string) {
    super(message);
    this.code = code;
    this.name = 'CardCryptoError';
  }
}

/** Odczyt klucza ze zmiennej środowiskowej (base64 albo hex, dokładnie 32 bajty). */
export function parseCardKey(raw: string | undefined | null): Buffer {
  const s = String(raw ?? '').trim();
  if (!s) throw new CardCryptoError('NO_KEY', 'Brak zmiennej CARD_DATA_KEY — zapis paszportów jest wyłączony.');
  let key: Buffer | null = null;
  if (/^[0-9a-fA-F]{64}$/.test(s)) key = Buffer.from(s, 'hex');
  else {
    try {
      const b = Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
      if (b.length === 32) key = b;
    } catch {
      key = null;
    }
  }
  if (!key || key.length !== 32) throw new CardCryptoError('BAD_KEY', 'CARD_DATA_KEY musi mieć 32 bajty (base64 albo 64 znaki hex).');
  return key;
}

/** Klucz z procesu; `null`, gdy nie ustawiony (wtedy API odpowiada „zapis paszportów wyłączony”). */
export function cardKeyFromEnv(env: Record<string, string | undefined> = process.env): Buffer | null {
  if (!env.CARD_DATA_KEY) return null;
  return parseCardKey(env.CARD_DATA_KEY);
}

const b64u = (b: Buffer) => b.toString('base64url');
const fromB64u = (s: string) => Buffer.from(s, 'base64url');

/** Szyfruje tekst (numer paszportu); `aad` = id uczestnika. */
export function encryptCardValue(plain: string, key: Buffer, aad: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALG, key, iv);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${VERSION}.${b64u(iv)}.${b64u(enc)}.${b64u(tag)}`;
}

/** Odszyfrowuje wartość zapisaną przez `encryptCardValue`; błąd przy złym kluczu, zmianie danych lub innym `aad`. */
export function decryptCardValue(stored: string, key: Buffer, aad: string): string {
  const parts = String(stored ?? '').split('.');
  if (parts.length !== 4 || parts[0] !== VERSION) throw new CardCryptoError('BAD_FORMAT', 'Nieznany format zaszyfrowanej wartości.');
  const [, iv, enc, tag] = parts;
  try {
    const d = createDecipheriv(ALG, key, fromB64u(iv));
    d.setAAD(Buffer.from(aad, 'utf8'));
    d.setAuthTag(fromB64u(tag));
    return Buffer.concat([d.update(fromB64u(enc)), d.final()]).toString('utf8');
  } catch {
    throw new CardCryptoError('DECRYPT_FAILED', 'Nie udało się odszyfrować (inny klucz albo uszkodzone dane).');
  }
}

/** Nowy losowy klucz (do jednorazowego wygenerowania i wpisania na Render). */
export function generateCardKey(): string {
  return randomBytes(32).toString('base64');
}
