import type { Logger } from '@nestjs/common';
import { emptyCardConfig, normalizeCardConfig, type CardConfig } from '../shared';

/**
 * Karta Uczestnika — odczyt konfiguracji eventu (tabela `EventCard`). Funkcje (nie serwis), żeby inne moduły
 * (Recepcja, zgłoszenia, maile) mogły ich użyć bez nowych zależności.
 */

export interface CardRow { instanceId: string; enabled: boolean; config: unknown; rev: number; updatedBy: string | null; updatedAt: Date }

export interface CardSettings {
  enabled: boolean;
  config: CardConfig;
}

/**
 * Ustawienia karty eventu. Brak wiersza albo błąd odczytu (np. tabela jeszcze nie istnieje tuż po wdrożeniu)
 * → karta wyłączona: strona zgłoszenia, zapisy i panel działają dokładnie jak bez tej funkcji.
 */
export async function readCardSettings(prisma: unknown, instanceId: string, logger?: Pick<Logger, 'warn'>): Promise<CardSettings> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const row = (await (prisma as any).eventCard.findUnique({ where: { instanceId } })) as CardRow | null;
    if (!row) return { enabled: false, config: emptyCardConfig() };
    return { enabled: row.enabled === true, config: normalizeCardConfig(row.config).config };
  } catch (e) {
    logger?.warn(`Odczyt karty uczestnika eventu ${instanceId} nieudany — ${(e as Error).message}`);
    return { enabled: false, config: emptyCardConfig() };
  }
}

/** RRRR-MM-DD w czasie polskim (koniec wydarzenia, terminy). */
export function warsawDate(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  const dt = typeof d === 'string' ? new Date(d) : d;
  if (Number.isNaN(dt.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(dt);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}
