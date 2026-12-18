import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { emptyLegalLinks, normalizeLegalLinks, type LegalLinks } from '../shared';

const CACHE_MS = 60_000;

/**
 * Adresy dokumentów prawnych organizatora (polityka prywatności / RODO, regulamin) — panel ▸ Ustawienia.
 * Przechowywane w `SiteSettings.legalLinks` (JSON, jeden wiersz „singleton”). System nie trzyma treści dokumentów.
 * Odczyt publiczny nigdy nie kończy się błędem: brak kolumny / tabeli / wpisu → pusty zestaw (zgody bez linków).
 */
@Injectable()
export class LegalService {
  private readonly logger = new Logger('LegalLinks');
  private cache: { at: number; links: LegalLinks } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  private get db() {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return this.prisma as any;
  }

  async getPublic(): Promise<LegalLinks> {
    const now = Date.now();
    if (this.cache && now - this.cache.at < CACHE_MS) return this.cache.links;
    let links = emptyLegalLinks();
    try {
      const row = await this.db.siteSettings.findUnique({ where: { id: 'singleton' }, select: { legalLinks: true } });
      links = normalizeLegalLinks(row?.legalLinks).links;
    } catch (e) {
      this.logger.warn(`Odczyt adresów dokumentów nie powiódł się (${(e as Error)?.name ?? 'błąd'}) — zgody bez linków.`);
      return links; // bez zapamiętywania błędu
    }
    this.cache = { at: now, links };
    return links;
  }

  async getAdmin(): Promise<{ links: LegalLinks }> {
    this.cache = null;
    return { links: await this.getPublic() };
  }

  async save(raw: unknown): Promise<{ links: LegalLinks; notes: string[] }> {
    const { links, notes } = normalizeLegalLinks(raw);
    await this.db.siteSettings.upsert({
      where: { id: 'singleton' },
      update: { legalLinks: links },
      create: { id: 'singleton', legalLinks: links },
    });
    this.cache = { at: Date.now(), links };
    return { links, notes };
  }
}
