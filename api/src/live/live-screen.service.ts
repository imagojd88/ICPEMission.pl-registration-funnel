import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { publicAppUrl } from '../invitations/guest-invite-config';
import { toLocalized } from '../admin/personal-os.mapper';
import { buildLiveStats, cleanLivePrivacy, countRoomsByType, isLiveKeyFormat, livePhase, liveRooms, roomAvailability, reservedSpots, waitingCount,
  type LivePayload, type LivePrivacy, type LiveRegRow, type LiveRoom, type PricingConfig, capacityState, priorityWindow, publicCapacityState, spotHolding } from '../shared';

/** Jak długo trzymamy w pamięci odpowiedź / rozpoznanie klucza (na event). */
export const LIVE_CACHE_MS = 3000;
/** Co ile front ma pytać (podpowiedź w odpowiedzi). */
export const LIVE_POLL_MS = 5000;
/** Limit zapytań z jednego adresu IP na minutę (kilka kart / okien na sali mieści się z zapasem). */
const RATE_PER_MIN = 120;
/** Limit NIEUDANYCH prób (zły klucz / slug) z jednego adresu IP na minutę. */
const FAIL_PER_MIN = 30;
const MAX_TRACKED = 2000;
/** Jak długo działająca para (slug, klucz) omija limit zapytań. */
const TRUSTED_MS = 10 * 60 * 1000;

export type LivePublicPayload = LivePayload;

interface Candidate { instanceId: string; key: string; privacy: LivePrivacy }
interface Cached<T> { at: number; value: Promise<T> }

/** Porównanie w stałym czasie (skróty SHA-256 mają równą długość, więc długość klucza nie wycieka). */
export function safeKeyEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(String(a)).digest();
  const hb = createHash('sha256').update(String(b)).digest();
  return timingSafeEqual(ha, hb);
}

export function newLiveKey(): string {
  return randomBytes(24).toString('base64url'); // 32 znaki, 192 bity
}

const notFound = () => new NotFoundException('Not found');

/**
 * „Ekran na żywo”: publiczny, tylko-odczytowy widok liczników eventu dla rzutnika.
 * Niczego nie zapisuje w zgłoszeniach, płatnościach ani liczniku miejsc.
 */
@Injectable()
export class LiveScreenService {
  private readonly resolved = new Map<string, Cached<Candidate[]>>();
  private readonly payloads = new Map<string, Cached<Omit<LivePublicPayload, 'serverTime'>>>();
  private readonly hits = new Map<string, { start: number; count: number; fails: number }>();
  /** skrót pary (slug, klucz), która ostatnio zadziałała → do kiedy omija limit zapytań */
  private readonly trusted = new Map<string, number>();

  constructor(private readonly prisma: PrismaService) {}

  // ── Publiczne ──────────────────────────────────────────────────────────────────────────

  /**
   * Zły / brakujący klucz, nieznany slug i wyłączony ekran dają TĘ SAMĄ odpowiedź 404 —
   * bez ujawniania, czy event istnieje.
   */
  async publicView(slug: string, key: unknown, ip: string): Promise<LivePublicPayload> {
    const who = ip || 'unknown';
    const s = String(slug ?? '');
    // Para (slug, klucz), która niedawno zadziałała, omija limit zapytań: ktoś na tej samej sieci Wi-Fi
    // (wspólny adres IP sali), kto zgaduje klucze, nie może w ten sposób zablokować ekranu prowadzącego.
    // To zwalnia tylko z limitu — klucz i tak jest sprawdzany niżej przy każdym żądaniu.
    const pair = createHash('sha256').update(`${s}\n${typeof key === 'string' ? key : ''}`).digest('hex');
    const known = (this.trusted.get(pair) ?? 0) > Date.now();
    if (!known && !this.allow(who)) throw new HttpException('Too many requests', HttpStatus.TOO_MANY_REQUESTS);
    if (!isLiveKeyFormat(key) || !/^[A-Za-z0-9_-]{1,120}$/.test(s)) {
      this.fail(who);
      throw notFound();
    }
    const candidates = await this.resolve(s);
    let hit: Candidate | null = null;
    for (const c of candidates) if (safeKeyEqual(c.key, key) && !hit) hit = c;
    if (!hit) {
      this.fail(who);
      throw notFound();
    }
    if (this.trusted.size > 200) this.trusted.clear();
    this.trusted.set(pair, Date.now() + TRUSTED_MS);
    const body = await this.payload(hit, s);
    return { ...body, serverTime: new Date().toISOString() };
  }

  private allow(ip: string): boolean {
    const now = Date.now();
    if (this.hits.size > MAX_TRACKED) {
      for (const [k, v] of this.hits) if (now - v.start > 60_000) this.hits.delete(k);
      if (this.hits.size > MAX_TRACKED) this.hits.clear();
    }
    const h = this.hits.get(ip);
    if (!h || now - h.start > 60_000) {
      this.hits.set(ip, { start: now, count: 1, fails: 0 });
      return true;
    }
    h.count += 1;
    return h.count <= RATE_PER_MIN && h.fails < FAIL_PER_MIN;
  }

  private fail(ip: string) {
    const h = this.hits.get(ip);
    if (h) h.fails += 1;
  }

  private cached<T>(map: Map<string, Cached<T>>, key: string, load: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const hit = map.get(key);
    if (hit && now - hit.at < LIVE_CACHE_MS) return hit.value;
    if (map.size > 300) {
      for (const [k, v] of map) if (now - v.at >= LIVE_CACHE_MS) map.delete(k);
      if (map.size > 300) map.clear();
    }
    // Jedno zapytanie do bazy na okno: równoczesne żądania dostają tę samą obietnicę.
    const value = load();
    const entry: Cached<T> = { at: now, value };
    map.set(key, entry);
    value.catch(() => {
      if (map.get(key) === entry) map.delete(key); // błędu bazy nie trzymamy w pamięci
    });
    return value;
  }

  /** Włączone ekrany z kluczem dla wszystkich edycji serii pod tym slugiem (zwykle jeden albo zero). */
  private resolve(slug: string): Promise<Candidate[]> {
    return this.cached(this.resolved, slug, async () => {
      const page = await this.prisma.registrationPage.findUnique({ where: { slug }, select: { seriesId: true } });
      if (!page) return [];
      const instances = await this.prisma.eventInstance.findMany({ where: { seriesId: page.seriesId }, select: { id: true } });
      if (!instances.length) return [];
      const rows = await this.prisma.eventLiveScreen.findMany({
        where: { instanceId: { in: instances.map((i: { id: string }) => i.id) }, enabled: true, key: { not: null } },
        select: { instanceId: true, key: true, privacy: true },
      });
      return (rows as Array<{ instanceId: string; key: string | null; privacy: string }>)
        .filter((r) => isLiveKeyFormat(r.key))
        .map((r) => ({ instanceId: r.instanceId, key: r.key as string, privacy: cleanLivePrivacy(r.privacy) }));
    });
  }

  private payload(c: Candidate, slug: string): Promise<Omit<LivePublicPayload, 'serverTime'>> {
    return this.cached(this.payloads, `${c.instanceId}|${c.privacy}|${slug}`, () => this.compute(c, slug));
  }

  /** Dwa zapytania: instancja (wybrane pola) + zgłoszenia nieanulowane (wybrane pola, bez uczestników i kwot). */
  private async compute(c: Candidate, slug: string): Promise<Omit<LivePublicPayload, 'serverTime'>> {
    const [inst, regsRaw] = await Promise.all([
      this.prisma.eventInstance.findUnique({
        where: { id: c.instanceId },
        select: {
          title: true, startsAt: true, endsAt: true, location: true, capacity: true, status: true,
          registrationOpensAt: true, pricingConfig: true, hardCapacity: true,
          waitlistPriorityStartedAt: true, waitlistPriorityUntil: true,
        },
      }),
      this.prisma.registration.findMany({
        where: { instanceId: c.instanceId, status: { not: 'CANCELLED' } },
        select: {
          id: true, status: true, createdAt: true, contact: true, roomsJson: true, roomsReserved: true,
          _count: { select: { participants: true } },
          payments: { where: { status: 'PAID' }, select: { createdAt: true } },
        },
      }),
    ]);
    if (!inst) throw notFound();
    const regs = regsRaw as Array<{
      id: string; status: string; createdAt: Date; contact: unknown; roomsJson: unknown; roomsReserved: boolean | null;
      _count: { participants: number }; payments: Array<{ createdAt: Date }>;
    }>;
    const now = Date.now();
    const cfg = (inst.pricingConfig ?? null) as unknown as PricingConfig | null;

    // Z danych kontaktowych bierzemy WYŁĄCZNIE imię, nazwisko (do inicjału) i kod kraju.
    const rows: LiveRegRow[] = regs.map((r) => {
      const contact = (r.contact ?? {}) as { firstName?: unknown; lastName?: unknown; countryCode?: unknown };
      const paidTimes = r.payments.map((p) => p.createdAt.getTime());
      return {
        id: createHmac('sha256', c.key).update(r.id).digest('hex').slice(0, 12),
        status: r.status,
        createdAt: r.createdAt,
        people: r._count.participants,
        firstName: contact.firstName,
        lastName: contact.lastName,
        countryCode: contact.countryCode,
        paidAt: paidTimes.length ? new Date(Math.min(...paidTimes)) : null,
      };
    });
    // Twardy limit miejsc: rezerwacje zaproszeń i liczba oczekujących — WYŁĄCZNIE liczby (z wpisów czytamy tylko
    // status, termin i liczbę osób; nigdy imię, e-mail ani kraj). Limit miękki → żadnego zapytania, wynik jak dotąd.
    const hard = (inst as { hardCapacity?: boolean | null }).hardCapacity === true && Number(inst.capacity) > 0;
    const spotEntries = hard
      ? ((await (this.prisma as unknown as { spotWaitlistEntry: { findMany: (a: unknown) => Promise<unknown> } }).spotWaitlistEntry.findMany({
          where: { instanceId: c.instanceId, status: { in: ['WAITING', 'INVITED'] } },
          select: { status: true, inviteExpiresAt: true, adults: true, children: true },
        })) as Array<{ status: string; inviteExpiresAt: Date | null; adults: number; children: number }>)
      : [];
    // Okno pierwszeństwa listy: wolne miejsca trzymane dla listy doliczamy do „zarezerwowanych” — ekran pokazuje wtedy
    // komplet z otwartą listą (sama liczba; żadnych danych osób). Okno nieczynne → liczby jak dotąd.
    let liveReserved = hard ? reservedSpots(spotEntries, now) : 0;
    if (hard) {
      const taken = rows.reduce((s, r) => s + (spotHolding(r.status) ? Math.max(1, Math.trunc(Number(r.people) || 0)) : 0), 0);
      const real = capacityState({ capacity: inst.capacity, hardCapacity: true, taken, reserved: liveReserved });
      const win = priorityWindow({
        state: real, waiting: waitingCount(spotEntries, now), now,
        startedAt: (inst as { waitlistPriorityStartedAt?: Date | null }).waitlistPriorityStartedAt,
        until: (inst as { waitlistPriorityUntil?: Date | null }).waitlistPriorityUntil,
      });
      liveReserved = publicCapacityState(real, win).reserved;
    }
    const stats = buildLiveStats(rows, {
      now, capacity: inst.capacity, privacy: c.privacy,
      ...(hard ? { hardCapacity: true, reserved: liveReserved, waitlistCount: waitingCount(spotEntries, now) } : {}),
    });

    // Stany pokoi — ta sama reguła co `instanceRoomUsage` / `roomAvailability`: pokój trzyma każde
    // zgłoszenie poza anulowanym; zgłoszenia „z rezerwy” (goście specjalni) liczone osobno.
    let rooms: LiveRoom[] = [];
    if (cfg?.rooms?.some((r) => Number(r.stock ?? 0) > 0)) {
      const used: Record<string, number> = {};
      const usedReserved: Record<string, number> = {};
      for (const r of regs) {
        const bucket = r.roomsReserved ? usedReserved : used;
        const counts = countRoomsByType(Array.isArray(r.roomsJson) ? (r.roomsJson as unknown as Array<{ roomId: string }>) : []);
        for (const [k, v] of Object.entries(counts)) bucket[k] = (bucket[k] ?? 0) + v;
      }
      rooms = liveRooms(cfg.rooms, roomAvailability(cfg, used, usedReserved));
    }

    return {
      slug,
      title: toLocalized(inst.title),
      startsAt: inst.startsAt.toISOString(),
      endsAt: inst.endsAt.toISOString(),
      location: inst.location ?? '',
      phase: livePhase({ status: inst.status, opensAt: inst.registrationOpensAt, now }),
      opensAt: inst.registrationOpensAt ? inst.registrationOpensAt.toISOString() : null,
      registerUrl: `${publicAppUrl()}/r/${encodeURIComponent(slug)}`,
      privacy: c.privacy,
      stats,
      rooms,
      pollMs: LIVE_POLL_MS,
    };
  }

  // ── Panel ──────────────────────────────────────────────────────────────────────────────

  private async slugOf(instanceId: string): Promise<string | null> {
    const inst = await this.prisma.eventInstance.findUnique({
      where: { id: instanceId },
      select: { series: { select: { page: { select: { slug: true } } } } },
    });
    if (!inst) throw new NotFoundException('Instance not found');
    return inst.series?.page?.slug ?? null;
  }

  private settingsDto(row: { enabled: boolean; key: string | null; privacy: string } | null, slug: string | null) {
    return {
      enabled: !!row?.enabled,
      privacy: cleanLivePrivacy(row?.privacy),
      /** klucz z linku — tylko dla zalogowanego administratora */
      key: row?.key ?? null,
      slug,
      appUrl: publicAppUrl(),
    };
  }

  async getSettings(instanceId: string) {
    const slug = await this.slugOf(instanceId);
    const row = await this.prisma.eventLiveScreen.findUnique({ where: { instanceId } });
    return this.settingsDto(row, slug);
  }

  /** Włącz / wyłącz i poziom prywatności. Pierwsze włączenie generuje klucz. */
  async updateSettings(instanceId: string, dto: { enabled?: unknown; privacy?: unknown }) {
    const slug = await this.slugOf(instanceId);
    const current = await this.prisma.eventLiveScreen.findUnique({ where: { instanceId } });
    const enabled = typeof dto?.enabled === 'boolean' ? dto.enabled : !!current?.enabled;
    const privacy = dto?.privacy !== undefined ? cleanLivePrivacy(dto.privacy) : cleanLivePrivacy(current?.privacy);
    const key = current?.key ?? (enabled ? newLiveKey() : null);
    const row = await this.prisma.eventLiveScreen.upsert({
      where: { instanceId },
      create: { instanceId, enabled, privacy, key },
      update: { enabled, privacy, key },
    });
    this.flush();
    return this.settingsDto(row, slug);
  }

  /** Nowy klucz — stary link przestaje działać (najpóźniej po czasie pamięci podręcznej). */
  async rotateKey(instanceId: string) {
    const slug = await this.slugOf(instanceId);
    const key = newLiveKey();
    const row = await this.prisma.eventLiveScreen.upsert({
      where: { instanceId },
      create: { instanceId, enabled: false, privacy: 'name', key },
      update: { key },
    });
    this.flush();
    return this.settingsDto(row, slug);
  }

  /** Po zmianie ustawień czyścimy pamięć tego procesu, żeby wyłączenie / nowy klucz działały od razu. */
  private flush() {
    this.resolved.clear();
    this.payloads.clear();
    this.trusted.clear();
  }
}
