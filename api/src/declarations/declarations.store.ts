import type { Logger } from '@nestjs/common';
import {
  declarationGuestLock, declarationToday, emptyDeclarationsConfig, isDeclared, normalizeDeclarationsConfig, publicDeclarations,
  readDeclarations, type DeclarationDef, type DeclarationLock, type DeclarationsConfig, type ParticipantDeclarations,
} from '../shared';

/**
 * „Deklaracje udziału” — odczyt konfiguracji eventu (tabela `EventDeclarations`) i widok dla gościa.
 * Funkcje (nie serwis), żeby `EventsService`, `RegistrationsService` i Recepcja mogły ich użyć bez nowych
 * zależności między modułami.
 */

export interface DeclarationsRow { instanceId: string; config: unknown; rev: number; updatedBy: string | null; updatedAt: Date }

/**
 * Konfiguracja deklaracji eventu. Brak wiersza, błąd odczytu (np. tabela jeszcze nie istnieje tuż po
 * wdrożeniu) → pusta lista: zapisy, strona gościa i panel działają dalej dokładnie jak bez tej funkcji.
 */
export async function readDeclarationsConfig(prisma: unknown, instanceId: string, logger?: Pick<Logger, 'warn'>): Promise<DeclarationsConfig> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const row = (await (prisma as any).eventDeclarations.findUnique({ where: { instanceId } })) as DeclarationsRow | null;
    if (!row) return emptyDeclarationsConfig();
    return normalizeDeclarationsConfig(row.config).config;
  } catch (e) {
    logger?.warn(`Odczyt deklaracji eventu ${instanceId} nieudany — ${(e as Error).message}`);
    return emptyDeclarationsConfig();
  }
}

/** Włączone deklaracje eventu (publiczna część konfiguracji — same etykiety, opisy i termin zmian). */
export async function readPublicDeclarations(prisma: unknown, instanceId: string, logger?: Pick<Logger, 'warn'>): Promise<DeclarationDef[]> {
  return publicDeclarations(await readDeclarationsConfig(prisma, instanceId, logger));
}

export interface GuestDeclarationsView {
  items: Array<{ id: string; label: DeclarationDef['label']; description?: DeclarationDef['description']; changeUntil: string | null; lock: DeclarationLock | null }>;
  people: Array<{ participantId: string; name: string; child: boolean; values: Record<string, boolean> }>;
}

/**
 * Sekcja deklaracji na stronie zgłoszenia `/z/<token>`: włączone deklaracje + stan per uczestnik.
 * `null`, gdy event nie ma włączonych deklaracji (odpowiedź strony zgłoszenia zostaje wtedy bez zmian).
 */
export function guestDeclarationsView(
  defs: DeclarationDef[],
  reg: { status: string; participants: Array<{ id: string; type: string; firstName: string; lastName: string | null; declarations?: unknown }> },
  today: string = declarationToday(),
): GuestDeclarationsView | null {
  if (!defs.length) return null;
  return {
    items: defs.map((d) => ({
      id: d.id,
      label: d.label,
      ...(d.description ? { description: d.description } : {}),
      changeUntil: d.changeUntil ?? null,
      lock: declarationGuestLock(d, reg.status, today),
    })),
    people: reg.participants.map((p) => ({
      participantId: p.id,
      name: `${p.firstName} ${p.lastName ?? ''}`.trim(),
      child: p.type === 'CHILD',
      values: Object.fromEntries(defs.map((d) => [d.id, isDeclared(p.declarations, d.id)])),
    })),
  };
}

/** Wpisy uczestnika do odpowiedzi panelu / Personal OS: pole pojawia się tylko, gdy uczestnik ma jakiś wpis. */
export function declarationsField(raw: unknown): { declarations?: ParticipantDeclarations } {
  const d = readDeclarations(raw);
  return Object.keys(d).length ? { declarations: d } : {};
}
