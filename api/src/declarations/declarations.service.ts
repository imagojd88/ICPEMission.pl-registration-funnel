import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import {
  applyDeclarationChoice, declarationGuestLock, declarationToday, normalizeDeclarationsConfig, publicDeclarations,
  type DeclarationsConfig,
} from '../shared';
import { guestDeclarationsView, readDeclarationsConfig, type DeclarationsRow, type GuestDeclarationsView } from './declarations.store';

export interface DeclarationsAdminView {
  /** numer wersji — panel odsyła go przy zapisie; inny niż w bazie → 409 */
  rev: number;
  config: DeclarationsConfig;
  updatedAt: string | null;
  updatedBy: string | null;
}

export const DECLARATIONS_CONFLICT_MESSAGE =
  'Deklaracje udziału zostały w międzyczasie zmienione (inna karta albo inna osoba). NIC nie zostało zapisane. ' +
  'Odśwież sekcję „Wydarzenie towarzyszące” i wprowadź zmiany ponownie.';

const MAX_CONFIG_BYTES = 20_000;
const MAX_CHANGES = 200;

/**
 * „Deklaracje udziału” w wydarzeniach towarzyszących (np. ewangelizacja po rekolekcjach):
 * konfiguracja per event (panel, ochrona wersji `rev`) + zmiana deklaracji przez gościa tokenem zgłoszenia.
 * Nie dotyka cen, płatności, limitów miejsc ani pokoi. Nie wysyła maili.
 * PRYWATNOŚĆ: w logach wyłącznie identyfikatory i liczby — nigdy imiona ani stan deklaracji konkretnej osoby.
 */
@Injectable()
export class DeclarationsService {
  private readonly logger = new Logger('EventDeclarations');

  constructor(private readonly prisma: PrismaService) {}

  private get db() {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return this.prisma as any;
  }

  private async assertInstance(instanceId: string) {
    const inst = await this.prisma.eventInstance.findUnique({ where: { id: instanceId }, select: { id: true } });
    if (!inst) throw new NotFoundException('Event not found');
  }

  private view(row: DeclarationsRow | null): DeclarationsAdminView {
    return {
      rev: Number(row?.rev ?? 0),
      config: normalizeDeclarationsConfig(row?.config ?? null).config,
      updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
      updatedBy: row?.updatedBy ?? null,
    };
  }

  /** Panel: pełna konfiguracja (także wyłączone deklaracje). */
  async get(instanceId: string): Promise<DeclarationsAdminView> {
    await this.assertInstance(instanceId);
    const row = (await this.db.eventDeclarations.findUnique({ where: { instanceId } })) as DeclarationsRow | null;
    return this.view(row);
  }

  /**
   * Zapis z panelu. `rev` jest OBOWIĄZKOWE i musi równać się wersji w bazie (0 = jeszcze nie zapisano) —
   * inaczej 409 i nic się nie zapisuje. Usunięcie deklaracji z listy NIE kasuje wpisów przy uczestnikach
   * (zostają w bazie pod swoim identyfikatorem; wrócą, gdy deklaracja o tym samym identyfikatorze wróci).
   */
  async save(instanceId: string, dto: { rev?: unknown; config?: unknown }, actor: string | undefined): Promise<DeclarationsAdminView & { problems: string[] }> {
    await this.assertInstance(instanceId);
    const rev = typeof dto?.rev === 'number' && Number.isInteger(dto.rev) && dto.rev >= 0 ? dto.rev : null;
    if (rev === null) throw new BadRequestException('Brak numeru wersji („rev”) — odśwież sekcję „Wydarzenie towarzyszące” i spróbuj ponownie.');
    if (dto.config === undefined || dto.config === null) throw new BadRequestException('Brak konfiguracji deklaracji („config”).');
    const size = Buffer.byteLength(JSON.stringify(dto.config), 'utf8');
    if (size > MAX_CONFIG_BYTES) throw new BadRequestException(`Konfiguracja deklaracji jest za duża (${Math.round(size / 1024)} kB).`);
    const { config, problems } = normalizeDeclarationsConfig(dto.config);
    const current = (await this.db.eventDeclarations.findUnique({ where: { instanceId } })) as DeclarationsRow | null;
    const currentRev = Number(current?.rev ?? 0);
    if (rev !== currentRev) {
      this.logger.warn(`Odrzucony zapis deklaracji eventu ${instanceId}: rev ${rev} ≠ ${currentRev} — ${actor ?? '?'}`);
      throw new ConflictException(DECLARATIONS_CONFLICT_MESSAGE);
    }
    if (!current) {
      try {
        await this.db.eventDeclarations.create({ data: { instanceId, config, rev: 1, updatedBy: actor ?? null } });
      } catch (e) {
        if ((e as { code?: string })?.code === 'P2002') throw new ConflictException(DECLARATIONS_CONFLICT_MESSAGE);
        throw e;
      }
    } else {
      const upd = (await this.db.eventDeclarations.updateMany({
        where: { instanceId, rev: currentRev },
        data: { config, rev: { increment: 1 }, updatedBy: actor ?? null },
      })) as { count: number };
      if (upd.count !== 1) throw new ConflictException(DECLARATIONS_CONFLICT_MESSAGE);
    }
    this.logger.log(`Zapisano deklaracje eventu ${instanceId} (rev ${currentRev + 1}, deklaracji: ${config.items.length}, włączonych: ${config.items.filter((i) => i.enabled).length}) — ${actor ?? '?'}`);
    const row = (await this.db.eventDeclarations.findUnique({ where: { instanceId } })) as DeclarationsRow | null;
    return { ...this.view(row), problems };
  }

  /**
   * Gość zmienia deklaracje na stronie zgłoszenia (token z maila). Działa także dla zgłoszeń złożonych przed
   * włączeniem funkcji („late opt-in”) i po opłaceniu. Odmowa (403): zgłoszenie anulowane, deklaracja wyłączona,
   * minął termin samodzielnych zmian. Odrzucenie jednej pozycji = nic nie zostaje zapisane.
   */
  async updateByToken(token: string, dto: { changes?: unknown }): Promise<GuestDeclarationsView> {
    const reg = await this.prisma.registration.findUnique({
      where: { editToken: String(token ?? '') },
      include: { participants: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
    });
    if (!reg) throw new NotFoundException('Registration not found');
    const raw = Array.isArray(dto?.changes) ? dto.changes : null;
    if (!raw || raw.length === 0) throw new BadRequestException('Brak zmian do zapisania.');
    if (raw.length > MAX_CHANGES) throw new BadRequestException('Za dużo zmian w jednym żądaniu.');
    const config = await readDeclarationsConfig(this.prisma, reg.instanceId, this.logger);
    const defs = publicDeclarations(config);
    const today = declarationToday();
    if (reg.status === 'CANCELLED') {
      throw new ForbiddenException('To zgłoszenie jest anulowane — deklaracji nie można zmienić (CANCELLED). Skontaktuj się z organizatorem.');
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const people = reg.participants as any as Array<{ id: string; type: string; firstName: string; lastName: string | null; declarations?: unknown }>;
    const byPerson = new Map<string, Record<string, boolean>>();
    for (const ch of raw) {
      const c = (ch ?? {}) as { participantId?: unknown; id?: unknown; on?: unknown };
      if (typeof c.participantId !== 'string' || typeof c.id !== 'string' || typeof c.on !== 'boolean') {
        throw new BadRequestException('Niepoprawna zmiana deklaracji.');
      }
      if (!people.some((p) => p.id === c.participantId)) throw new BadRequestException('Ta osoba nie należy do tego zgłoszenia.');
      const def = defs.find((d) => d.id === c.id);
      const lock = declarationGuestLock(def, reg.status, today);
      if (lock === 'DISABLED') throw new ForbiddenException('Ta deklaracja nie jest dostępna dla tego wydarzenia (DISABLED).');
      if (lock === 'DEADLINE') {
        throw new ForbiddenException('Minął termin samodzielnej zmiany tej deklaracji (DEADLINE). Napisz do organizatora — zmieni ją za Ciebie.');
      }
      if (lock) throw new ForbiddenException(`Deklaracji nie można teraz zmienić (${lock}).`);
      byPerson.set(c.participantId, { ...(byPerson.get(c.participantId) ?? {}), [c.id]: c.on });
    }
    const nowIso = new Date().toISOString();
    let changedCount = 0;
    for (const p of people) {
      const choice = byPerson.get(p.id);
      if (!choice) continue;
      const { next, changed } = applyDeclarationChoice(p.declarations, choice, 'guest', nowIso);
      if (!changed.length) continue;
      await this.db.participant.update({ where: { id: p.id }, data: { declarations: next } });
      p.declarations = next;
      changedCount += changed.length;
    }
    if (changedCount) this.logger.log(`Zgłoszenie ${reg.id}: gość zmienił deklaracje udziału (zmian: ${changedCount}).`);
    return guestDeclarationsView(defs, { status: reg.status, participants: people }, today) as GuestDeclarationsView;
  }
}
