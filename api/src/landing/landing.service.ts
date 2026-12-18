import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { LANDING_LIMITS, linkPreviewSignature, normalizeLandingConfig, publicLandingConfig, type LandingConfig } from '../shared';
import { LinkPreviewRefreshService } from './link-preview-refresh.service';

export interface LandingAdminView {
  enabled: boolean;
  /** numer wersji — panel odsyła go przy zapisie; inny niż w bazie → 409 */
  rev: number;
  config: LandingConfig;
  updatedAt: string | null;
  updatedBy: string | null;
  slug: string | null;
}

export const LANDING_CONFLICT_MESSAGE =
  'Strona wydarzenia została w międzyczasie zmieniona (inna karta albo inna osoba). NIC nie zostało zapisane. ' +
  'Odśwież sekcję „Strona wydarzenia” i wprowadź zmiany ponownie.';

interface Row { instanceId: string; enabled: boolean; config: unknown; rev: number; updatedBy: string | null; updatedAt: Date }

/**
 * Publiczna wersja landingu eventu: `null`, gdy landing jest wyłączony, pusty albo go nie ma.
 * Ukryte sekcje są wycinane tutaj — nie wychodzą poza panel. Błąd odczytu (np. tabela jeszcze
 * nie istnieje tuż po wdrożeniu) nie może zepsuć strony zapisów → `null`.
 * Funkcja (nie metoda serwisu), żeby `EventsService` mógł jej użyć bez nowej zależności.
 */
export async function readPublicLanding(prisma: unknown, instanceId: string, logger?: Pick<Logger, 'warn'>): Promise<{ rev: number; config: LandingConfig } | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const row = (await (prisma as any).eventLanding.findUnique({ where: { instanceId } })) as Row | null;
    if (!row || row.enabled !== true) return null;
    const config = publicLandingConfig(row.config as LandingConfig);
    if (!config.sections.length) return null;
    return { rev: Number(row.rev ?? 0), config };
  } catch (e) {
    logger?.warn(`Odczyt landingu eventu ${instanceId} nieudany — ${(e as Error).message}`);
    return null;
  }
}

/**
 * „Strona wydarzenia” (landing page): odczyt publiczny + zapis z panelu z ochroną wersji (`rev`).
 * Nie dotyka zgłoszeń, cennika, płatności ani strony serii.
 */
@Injectable()
export class LandingService {
  private readonly logger = new Logger('EventLanding');

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly linkPreview?: LinkPreviewRefreshService,
  ) {}

  private get db() {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return this.prisma as any;
  }

  private async slugOf(instanceId: string): Promise<{ slug: string | null }> {
    const inst = await this.prisma.eventInstance.findUnique({ where: { id: instanceId }, select: { seriesId: true } });
    if (!inst) throw new NotFoundException('Event not found');
    const page = await this.prisma.registrationPage.findUnique({ where: { seriesId: inst.seriesId }, select: { slug: true } });
    return { slug: page?.slug ?? null };
  }

  private view(row: Row | null, slug: string | null): LandingAdminView {
    return {
      enabled: row?.enabled === true,
      rev: Number(row?.rev ?? 0),
      config: normalizeLandingConfig(row?.config ?? null).config,
      updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
      updatedBy: row?.updatedBy ?? null,
      slug,
    };
  }

  /** Publiczna wersja landingu (patrz `readPublicLanding`). */
  publicFor(instanceId: string) {
    return readPublicLanding(this.prisma, instanceId, this.logger);
  }

  /** Panel: pełna konfiguracja (z ukrytymi sekcjami), także gdy landing jest wyłączony. */
  async get(instanceId: string): Promise<LandingAdminView> {
    const { slug } = await this.slugOf(instanceId);
    const row = (await this.db.eventLanding.findUnique({ where: { instanceId } })) as Row | null;
    return this.view(row, slug);
  }

  /**
   * Zapis z panelu. `rev` jest OBOWIĄZKOWE i musi równać się wersji w bazie (0 = jeszcze nie zapisano):
   * inaczej 409 i nic się nie zapisuje. Zapis warunkowy po `rev` — z dwóch równoczesnych zapisów drugi dostaje 409.
   */
  async save(instanceId: string, dto: { rev?: unknown; enabled?: unknown; config?: unknown }, actor: string | undefined): Promise<LandingAdminView & { problems: string[]; linkPreview: 'unchanged' | 'scheduled' | 'not-configured' }> {
    const { slug } = await this.slugOf(instanceId);
    const rev = typeof dto?.rev === 'number' && Number.isInteger(dto.rev) && dto.rev >= 0 ? dto.rev : null;
    if (rev === null) throw new BadRequestException('Brak numeru wersji („rev”) — odśwież sekcję „Strona wydarzenia” i spróbuj ponownie.');
    if (dto.enabled !== undefined && typeof dto.enabled !== 'boolean') throw new BadRequestException('Pole „enabled” musi mieć wartość tak / nie.');
    const current = (await this.db.eventLanding.findUnique({ where: { instanceId } })) as Row | null;
    const currentRev = Number(current?.rev ?? 0);
    if (rev !== currentRev) {
      this.logger.warn(`Odrzucony zapis landingu eventu ${instanceId}: rev ${rev} ≠ ${currentRev} — ${actor ?? '?'}`);
      throw new ConflictException(LANDING_CONFLICT_MESSAGE);
    }
    let config: LandingConfig | undefined;
    let problems: string[] = [];
    if (dto.config !== undefined) {
      const size = Buffer.byteLength(JSON.stringify(dto.config ?? null), 'utf8');
      if (size > LANDING_LIMITS.bytes) throw new BadRequestException(`Treść strony jest za duża (${Math.round(size / 1024)} kB; limit ${Math.round(LANDING_LIMITS.bytes / 1024)} kB).`);
      const norm = normalizeLandingConfig(dto.config);
      config = norm.config;
      problems = norm.problems;
    }
    const enabled = dto.enabled === undefined ? current?.enabled === true : dto.enabled === true;
    const finalConfig = config ?? normalizeLandingConfig(current?.config ?? null).config;
    if (enabled && !finalConfig.sections.some((s) => s.visible)) {
      throw new BadRequestException('Nie można włączyć strony wydarzenia bez żadnej widocznej sekcji — dodaj sekcje albo wczytaj treść.');
    }
    if (!current) {
      try {
        await this.db.eventLanding.create({ data: { instanceId, enabled, config: finalConfig, rev: 1, updatedBy: actor ?? null } });
      } catch (e) {
        // ktoś utworzył wiersz w tej samej chwili (klucz główny) → traktujemy jak konflikt wersji
        if ((e as { code?: string })?.code === 'P2002') throw new ConflictException(LANDING_CONFLICT_MESSAGE);
        throw e;
      }
    } else {
      const upd = (await this.db.eventLanding.updateMany({
        where: { instanceId, rev: currentRev },
        data: { enabled, config: finalConfig, rev: { increment: 1 }, updatedBy: actor ?? null },
      })) as { count: number };
      if (upd.count !== 1) throw new ConflictException(LANDING_CONFLICT_MESSAGE);
    }
    this.logger.log(`Zapisano landing eventu ${instanceId} (rev ${currentRev + 1}, ${enabled ? 'włączony' : 'wyłączony'}, sekcji: ${finalConfig.sections.length}) — ${actor ?? '?'}`);
    // „Podgląd linku” (WhatsApp, Messenger…) powstaje przy buildzie frontu: gdy zmieniło się coś, od czego zależy
    // (pola „Podgląd linku”, nagłówek, włączenie strony) — planujemy przebudowę frontu Deploy Hookiem.
    let linkPreview: 'unchanged' | 'scheduled' | 'not-configured' = 'unchanged';
    try {
      const before = linkPreviewSignature(current?.enabled === true, publicLandingConfig((current?.config ?? null) as LandingConfig | null));
      const after = linkPreviewSignature(enabled, publicLandingConfig(finalConfig));
      if (before !== after) linkPreview = this.linkPreview ? this.linkPreview.request(`landing ${slug ?? instanceId}`) : 'not-configured';
    } catch (e) {
      this.logger.warn(`Podgląd linku: nie udało się zaplanować przebudowy frontu — ${(e as Error).message}`);
    }
    const row = (await this.db.eventLanding.findUnique({ where: { instanceId } })) as Row | null;
    return { ...this.view(row, slug), problems, linkPreview };
  }
}
