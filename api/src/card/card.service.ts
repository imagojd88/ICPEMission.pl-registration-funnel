import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, ServiceUnavailableException,
  type OnModuleDestroy, type OnModuleInit,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  arrivalRows, cardAdminFlags, cardCompleteness, cardDueState, cardGuestLock, cardToday, cleanCitizenship, cleanDietStatus,
  dietOpenForGuest, isAfterCardDue, maskPassport, mergeLegForGuest, needsPassport, nextDietStatus, normalizeCardConfig,
  normalizeTravelLegs, partnerLinkFor, passportExpiresBeforeEvent, publicCardConfig, roomVisibleToGuest, suggestCitizenship,
  validatePassport, type CardConfig, type TravelLegData, type TransportHelp,
} from '../shared';
import { readCardSettings, warsawDate, type CardRow, type CardSettings } from './card.store';
import { cardKeyFromEnv, decryptCardValue, encryptCardValue, CardCryptoError } from './card-crypto';

/**
 * Karta Uczestnika (docs/24-plan-karta-uczestnika.md): podróż, prośba o transport, obywatelstwo i paszport
 * obcokrajowców, akceptacja diet, notatki organizatora, dziennik zmian.
 *
 * PRYWATNOŚĆ: numer paszportu wyłącznie zaszyfrowany w bazie (AES-256-GCM, `CARD_DATA_KEY`), na zewnątrz tylko
 * zamaskowany; pełny numer zwraca wyłącznie `revealPassport` (SUPER_ADMIN / ADMIN, wpis w dzienniku).
 * W logach i w dzienniku: identyfikatory i liczby — nigdy numer paszportu ani treść diety.
 * Nie dotyka cen, płatności, limitów miejsc ani pokoi. Nie wysyła maili (etap 6).
 */

export const CARD_CONFLICT_MESSAGE =
  'Ustawienia karty uczestnika zostały w międzyczasie zmienione (inna karta albo inna osoba). NIC nie zostało zapisane. ' +
  'Odśwież sekcję „Karta uczestnika” i wprowadź zmiany ponownie.';

const MAX_CONFIG_BYTES = 30_000;
const MAX_NOTE = 4000;
const MAX_DIET = 300;
const REVEAL_ROLES = ['SUPER_ADMIN', 'ADMIN'];

type Db = any; // eslint-disable-line @typescript-eslint/no-explicit-any

interface PersonRow {
  id: string;
  type: string;
  firstName: string;
  lastName: string | null;
  age: number | null;
  dietary: string | null;
  citizenship?: string | null;
  passportRequested?: boolean | null;
  dietStatus?: string | null;
  dietReviewNote?: string | null;
  dietReviewedBy?: string | null;
  dietReviewedAt?: Date | null;
}

interface LegRow extends TravelLegData {
  id: string;
  registrationId: string;
  transportNote: string | null;
  updatedBy: string;
  updatedAt: Date;
}

interface DocRow {
  participantId: string;
  registrationId: string;
  instanceId: string;
  numberEnc: string;
  numberLast4: string;
  issuingCountry: string | null;
  expiresOn: string | null;
  nameAsInDoc: string | null;
  birthDate: string | null;
  updatedBy: string;
  updatedAt: Date;
}

interface NoteRow {
  id: string;
  registrationId: string;
  participantId: string | null;
  body: string;
  visibility: string;
  showAtDesk: boolean;
  pinned: boolean;
  mailedAt: Date | null;
  readByGuestAt: Date | null;
  createdBy: string;
  createdAt: Date;
  updatedAt: Date;
}

interface RegRow {
  id: string;
  instanceId: string;
  status: string;
  locale: string;
  contact: unknown;
  roomLabel: string | null;
  participants: PersonRow[];
  instance: { id: string; startsAt: Date; endsAt: Date };
}

const personName = (p: Pick<PersonRow, 'firstName' | 'lastName'>) => `${p.firstName} ${p.lastName ?? ''}`.trim();

function legOut(l: LegRow) {
  return {
    id: l.id,
    direction: l.direction,
    mode: l.mode,
    airport: l.airport,
    carrier: l.carrier,
    flightNo: l.flightNo,
    fromPlace: l.fromPlace,
    localTime: l.localTime,
    participantIds: l.participantIds ?? [],
    transportHelp: l.transportHelp,
    transportPersons: l.transportPersons,
    transportNeeds: (l.transportNeeds ?? null) as TravelLegData['transportNeeds'],
    note: l.note,
  };
}

@Injectable()
export class CardService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger('ParticipantCard');
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly prisma: PrismaService) {}

  private get db(): Db {
    return this.prisma as Db;
  }

  // ── retencja paszportów ──────────────────────────────────────────────────────────────────

  onModuleInit() {
    if (process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.purgeExpiredPassports().catch(() => undefined), 6 * 60 * 60_000);
    setTimeout(() => void this.purgeExpiredPassports().catch(() => undefined), 60_000);
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Kasuje paszporty eventów zakończonych dawniej niż `retentionDaysAfterEvent` (domyślnie 30 dni). */
  async purgeExpiredPassports(now = new Date()): Promise<number> {
    let total = 0;
    const groups = (await this.db.participantDocument.groupBy({ by: ['instanceId'] })) as Array<{ instanceId: string }>;
    for (const g of groups) {
      const inst = await this.prisma.eventInstance.findUnique({ where: { id: g.instanceId }, select: { endsAt: true } });
      const settings = await readCardSettings(this.prisma, g.instanceId, this.logger);
      const days = settings.config.documents.retentionDaysAfterEvent;
      // Usunięty event → paszporty też.
      const due = !inst || now.getTime() > inst.endsAt.getTime() + days * 86_400_000;
      if (!due) continue;
      const res = (await this.db.participantDocument.deleteMany({ where: { instanceId: g.instanceId } })) as { count: number };
      total += res.count;
      if (res.count) this.logger.log(`Retencja: usunięto ${res.count} paszport(ów) eventu ${g.instanceId}.`);
    }
    return total;
  }

  // ── wspólne ─────────────────────────────────────────────────────────────────────────────

  private async loadReg(where: { id?: string; editToken?: string }): Promise<RegRow> {
    const reg = (await this.prisma.registration.findUnique({
      where: where as { id: string },
      include: {
        participants: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        instance: { select: { id: true, startsAt: true, endsAt: true } },
      },
    })) as unknown as RegRow | null;
    if (!reg) throw new NotFoundException('Registration not found');
    return reg;
  }

  private async loadParts(regId: string) {
    const [legs, docs, notes] = await Promise.all([
      this.db.travelLeg.findMany({ where: { registrationId: regId }, orderBy: [{ direction: 'asc' }, { localTime: 'asc' }] }) as Promise<LegRow[]>,
      this.db.participantDocument.findMany({ where: { registrationId: regId } }) as Promise<DocRow[]>,
      this.db.registrationNote.findMany({ where: { registrationId: regId }, orderBy: [{ pinned: 'desc' }, { createdAt: 'desc' }] }) as Promise<NoteRow[]>,
    ]);
    return { legs, docs, notes };
  }

  private async log(entry: {
    instanceId: string; registrationId: string; participantId?: string | null; section: string; action: string; actor: string;
    afterDeadline?: boolean; detail?: Record<string, unknown>;
  }) {
    try {
      await this.db.cardChangeLog.create({
        data: {
          instanceId: entry.instanceId,
          registrationId: entry.registrationId,
          participantId: entry.participantId ?? null,
          section: entry.section,
          action: entry.action,
          actor: entry.actor,
          afterDeadline: entry.afterDeadline === true,
          ...(entry.detail ? { detail: entry.detail } : {}),
        },
      });
    } catch (e) {
      this.logger.warn(`Dziennik karty (${entry.registrationId}) — zapis nieudany: ${(e as Error).message}`);
    }
  }

  private state(reg: RegRow, legs: LegRow[], docs: DocRow[]) {
    const hasDoc = new Set(docs.map((d) => d.participantId));
    return {
      status: reg.status,
      participants: reg.participants.map((p) => ({
        id: p.id,
        firstName: p.firstName,
        type: p.type,
        citizenship: p.citizenship ?? null,
        passportRequested: p.passportRequested ?? null,
        hasPassport: hasDoc.has(p.id),
        dietary: p.dietary,
        dietStatus: p.dietStatus ?? null,
      })),
      legs: legs.map((l) => ({ direction: l.direction, participantIds: l.participantIds ?? [], transportHelp: l.transportHelp })),
    };
  }

  private regCountry(reg: RegRow): string | null {
    return suggestCitizenship(((reg.contact ?? {}) as { countryCode?: string }).countryCode);
  }

  // ── widok gościa ─────────────────────────────────────────────────────────────────────────

  private guestView(reg: RegRow, settings: CardSettings, parts: { legs: LegRow[]; docs: DocRow[]; notes: NoteRow[] }) {
    const cfg = settings.config;
    const today = cardToday();
    const endDate = warsawDate(reg.instance.endsAt);
    const docBy = new Map(parts.docs.map((d) => [d.participantId, d]));
    const suggested = this.regCountry(reg);
    const st = this.state(reg, parts.legs, parts.docs);
    const partnerUrl = cfg.travel.transportHelp.enabled ? cfg.travel.transportHelp.partnerUrl ?? null : null;
    return {
      enabled: true,
      config: publicCardConfig(cfg),
      today,
      eventEnd: endDate,
      dueState: cardDueState(cfg, today),
      lock: cardGuestLock(reg.status, endDate, today),
      dietOpen: dietOpenForGuest(cfg, today),
      completeness: cardCompleteness(cfg, st),
      room: roomVisibleToGuest(cfg, today) && reg.roomLabel ? { label: reg.roomLabel } : null,
      people: reg.participants.map((p) => {
        const d = docBy.get(p.id);
        return {
          participantId: p.id,
          name: personName(p),
          child: p.type === 'CHILD',
          age: p.type === 'CHILD' ? p.age : null,
          citizenship: p.citizenship ?? null,
          citizenshipSuggested: p.citizenship ? null : suggested,
          needsPassport: needsPassport(p, cfg),
          passport: d
            ? {
                masked: maskPassport(d.numberLast4),
                issuingCountry: d.issuingCountry,
                expiresOn: d.expiresOn,
                nameAsInDoc: d.nameAsInDoc,
                birthDate: d.birthDate,
                expiresBeforeEvent: passportExpiresBeforeEvent(d.expiresOn, endDate),
              }
            : null,
          dietary: p.dietary,
          dietStatus: cfg.diets.review ? cleanDietStatus(p.dietStatus) : null,
          dietReviewNote: p.dietStatus === 'NEEDS_CONTACT' ? p.dietReviewNote ?? null : null,
        };
      }),
      legs: parts.legs.map((l) => ({
        ...legOut(l),
        partnerLink: l.transportHelp !== 'NONE' ? partnerLinkFor(partnerUrl, l) : null,
      })),
      notes: parts.notes
        .filter((n) => n.visibility === 'GUEST')
        .map((n) => ({ id: n.id, body: n.body, createdAt: n.createdAt.toISOString(), read: !!n.readByGuestAt })),
    };
  }

  /** GET /registrations/manage/:token/card — `{ enabled: false }`, gdy event nie ma włączonej karty. */
  async getByToken(token: string) {
    const reg = await this.loadReg({ editToken: String(token ?? '') });
    const settings = await readCardSettings(this.prisma, reg.instanceId, this.logger);
    if (!settings.enabled) return { enabled: false };
    return this.guestView(reg, settings, await this.loadParts(reg.id));
  }

  private async guestContext(token: string) {
    const reg = await this.loadReg({ editToken: String(token ?? '') });
    const settings = await readCardSettings(this.prisma, reg.instanceId, this.logger);
    if (!settings.enabled) throw new ForbiddenException('Karta uczestnika nie jest dostępna dla tego wydarzenia (DISABLED).');
    const lock = cardGuestLock(reg.status, warsawDate(reg.instance.endsAt));
    if (lock === 'CANCELLED') throw new ForbiddenException('To zgłoszenie jest anulowane — karty nie można zmienić (CANCELLED).');
    if (lock === 'ENDED') throw new ForbiddenException('Wydarzenie się zakończyło — karta jest tylko do odczytu (ENDED).');
    return { reg, settings };
  }

  private person(reg: RegRow, participantId: string): PersonRow {
    const p = reg.participants.find((x) => x.id === participantId);
    if (!p) throw new BadRequestException('Ta osoba nie należy do tego zgłoszenia.');
    return p;
  }

  // ── podróż ──────────────────────────────────────────────────────────────────────────────

  /**
   * Zapis całej listy odcinków (gość albo admin). Odcinki z `id` są aktualizowane, nowe tworzone, brakujące usuwane.
   * Stan prośby o transport: gość nie ustawia „załatwione”; zmiana logistyki cofa „załatwione” na „zgłoszone”.
   */
  private async replaceLegs(reg: RegRow, cfg: CardConfig, raw: unknown, actor: string) {
    if (!cfg.travel.enabled) throw new ForbiddenException('Sekcja podróży jest wyłączona dla tego wydarzenia (DISABLED).');
    const res = normalizeTravelLegs(raw, reg.participants.map((p) => p.id), cfg);
    if (!res.ok) {
      const codes = [...new Set(res.errors.map((e) => e.error))].join(', ');
      throw new BadRequestException(`Niepoprawne dane podróży (${codes}).`);
    }
    const prev = (await this.db.travelLeg.findMany({ where: { registrationId: reg.id } })) as LegRow[];
    const prevById = new Map(prev.map((l) => [l.id, l]));
    const keep = new Set<string>();
    const ops: unknown[] = [];
    for (const leg of res.legs) {
      const old = leg.id ? prevById.get(leg.id) : undefined;
      const help: TransportHelp = mergeLegForGuest(old ?? null, leg);
      const data = {
        direction: leg.direction,
        mode: leg.mode,
        airport: leg.airport,
        carrier: leg.carrier,
        flightNo: leg.flightNo,
        fromPlace: leg.fromPlace,
        localTime: leg.localTime,
        participantIds: leg.participantIds,
        transportHelp: help,
        transportPersons: leg.transportPersons,
        transportNeeds: leg.transportNeeds ?? undefined,
        note: leg.note,
        updatedBy: actor,
      };
      if (old) {
        keep.add(old.id);
        // Pole JSON: „brak” trzeba zapisać jako Prisma.DbNull (zwykłe null Prisma odrzuca).
        ops.push(this.db.travelLeg.update({ where: { id: old.id }, data: { ...data, transportNeeds: leg.transportNeeds ?? (Prisma as unknown as { DbNull: unknown }).DbNull } }));
      } else {
        ops.push(this.db.travelLeg.create({ data: { registrationId: reg.id, ...data } }));
      }
    }
    const removed = prev.filter((l) => !keep.has(l.id)).map((l) => l.id);
    if (removed.length) ops.unshift(this.db.travelLeg.deleteMany({ where: { id: { in: removed } } }));
    await this.prisma.$transaction(ops as never);
    await this.log({
      instanceId: reg.instanceId, registrationId: reg.id, section: 'TRAVEL', action: 'REPLACE', actor,
      afterDeadline: isAfterCardDue(cfg),
      detail: { legs: res.legs.length, removed: removed.length, transportRequested: res.legs.filter((l) => l.transportHelp !== 'NONE').length },
    });
  }

  async putTravelByToken(token: string, dto: { legs?: unknown }) {
    const { reg, settings } = await this.guestContext(token);
    await this.replaceLegs(reg, settings.config, dto?.legs, 'guest');
    return this.getByToken(token);
  }

  // ── osoba: obywatelstwo, dieta ──────────────────────────────────────────────────────────

  async patchPersonByToken(token: string, participantId: string, dto: { citizenship?: unknown; dietary?: unknown }) {
    const { reg, settings } = await this.guestContext(token);
    const p = this.person(reg, participantId);
    const cfg = settings.config;
    const data: Record<string, unknown> = {};
    const after = isAfterCardDue(cfg);
    if (dto && 'citizenship' in dto) {
      if (!cfg.documents.enabled) throw new ForbiddenException('Ta sekcja jest wyłączona dla tego wydarzenia (DISABLED).');
      const c = dto.citizenship === null || dto.citizenship === '' ? null : cleanCitizenship(dto.citizenship);
      if (dto.citizenship && !c) throw new BadRequestException('Niepoprawny kraj obywatelstwa (CITIZENSHIP).');
      if (c !== (p.citizenship ?? null)) data.citizenship = c;
    }
    if (dto && 'dietary' in dto) {
      if (!dietOpenForGuest(cfg)) throw new ForbiddenException('Minął termin zmiany diety (DEADLINE). Napisz do organizatora.');
      const next = typeof dto.dietary === 'string' ? dto.dietary.replace(/\s+/g, ' ').trim().slice(0, MAX_DIET) : '';
      if (next !== (p.dietary ?? '')) {
        data.dietary = next || null;
        data.dietStatus = nextDietStatus(p.dietary, next, p.dietStatus, cfg.diets.review, 'guest');
        data.dietReviewNote = null;
        data.dietReviewedBy = null;
        data.dietReviewedAt = null;
      }
    }
    if (Object.keys(data).length) {
      await this.db.participant.update({ where: { id: p.id }, data });
      if ('citizenship' in data) {
        await this.log({ instanceId: reg.instanceId, registrationId: reg.id, participantId: p.id, section: 'CITIZENSHIP', action: 'SET', actor: 'guest', afterDeadline: after, detail: { citizenship: data.citizenship } });
      }
      if ('dietary' in data) {
        await this.log({ instanceId: reg.instanceId, registrationId: reg.id, participantId: p.id, section: 'DIET', action: 'CHANGED', actor: 'guest', afterDeadline: after });
      }
    }
    return this.getByToken(token);
  }

  // ── paszport ────────────────────────────────────────────────────────────────────────────

  private cardKey(): Buffer {
    try {
      const key = cardKeyFromEnv();
      if (!key) throw new CardCryptoError('NO_KEY', 'Brak CARD_DATA_KEY');
      return key;
    } catch (e) {
      this.logger.error(`Paszporty: ${(e as Error).message}`);
      throw new ServiceUnavailableException('Zapis danych paszportu jest chwilowo niedostępny (NO_KEY). Spróbuj później albo napisz do organizatora.');
    }
  }

  private async savePassport(reg: RegRow, cfg: CardConfig, p: PersonRow, raw: unknown, actor: string, requireNeeded: boolean) {
    if (!cfg.documents.enabled) throw new ForbiddenException('Sekcja paszportu jest wyłączona dla tego wydarzenia (DISABLED).');
    if (requireNeeded && !needsPassport(p, cfg)) {
      throw new ForbiddenException('Dla tej osoby nie zbieramy danych paszportu (NOT_REQUIRED).');
    }
    const v = validatePassport(raw, cfg.documents.fields);
    if (!v.ok) throw new BadRequestException(`Niepoprawne dane paszportu (${v.errors.join(', ')}).`);
    const key = this.cardKey();
    const data = {
      registrationId: reg.id,
      instanceId: reg.instanceId,
      kind: 'PASSPORT',
      numberEnc: encryptCardValue(v.value.number, key, p.id),
      numberLast4: v.value.last4,
      issuingCountry: v.value.issuingCountry,
      expiresOn: v.value.expiresOn,
      nameAsInDoc: v.value.nameAsInDoc,
      birthDate: v.value.birthDate,
      updatedBy: actor,
    };
    await this.db.participantDocument.upsert({ where: { participantId: p.id }, create: { participantId: p.id, ...data }, update: data });
    await this.log({ instanceId: reg.instanceId, registrationId: reg.id, participantId: p.id, section: 'DOCUMENT', action: 'SAVED', actor, afterDeadline: isAfterCardDue(cfg) });
  }

  async putPassportByToken(token: string, participantId: string, dto: unknown) {
    const { reg, settings } = await this.guestContext(token);
    await this.savePassport(reg, settings.config, this.person(reg, participantId), dto, 'guest', true);
    return this.getByToken(token);
  }

  // ── wiadomości ──────────────────────────────────────────────────────────────────────────

  async markNotesReadByToken(token: string) {
    const reg = await this.loadReg({ editToken: String(token ?? '') });
    await this.db.registrationNote.updateMany({ where: { registrationId: reg.id, visibility: 'GUEST', readByGuestAt: null }, data: { readByGuestAt: new Date() } });
    return { ok: true };
  }

  // ══ PANEL ════════════════════════════════════════════════════════════════════════════════

  private async assertInstance(instanceId: string) {
    const inst = await this.prisma.eventInstance.findUnique({ where: { id: instanceId }, select: { id: true } });
    if (!inst) throw new NotFoundException('Event not found');
  }

  private configView(row: CardRow | null) {
    return {
      rev: Number(row?.rev ?? 0),
      enabled: row?.enabled === true,
      config: normalizeCardConfig(row?.config ?? null).config,
      updatedAt: row?.updatedAt ? row.updatedAt.toISOString() : null,
      updatedBy: row?.updatedBy ?? null,
      passportsAvailable: (() => {
        try {
          return !!cardKeyFromEnv();
        } catch {
          return false;
        }
      })(),
    };
  }

  async getConfig(instanceId: string) {
    await this.assertInstance(instanceId);
    return this.configView((await this.db.eventCard.findUnique({ where: { instanceId } })) as CardRow | null);
  }

  /** Zapis z ochroną wersji (jak deklaracje): `rev` musi równać się wersji w bazie. */
  async saveConfig(instanceId: string, dto: { rev?: unknown; enabled?: unknown; config?: unknown }, actor: string | undefined) {
    await this.assertInstance(instanceId);
    const rev = typeof dto?.rev === 'number' && Number.isInteger(dto.rev) && dto.rev >= 0 ? dto.rev : null;
    if (rev === null) throw new BadRequestException('Brak numeru wersji („rev”) — odśwież sekcję „Karta uczestnika”.');
    if (dto.config === undefined || dto.config === null) throw new BadRequestException('Brak konfiguracji karty („config”).');
    const size = Buffer.byteLength(JSON.stringify(dto.config), 'utf8');
    if (size > MAX_CONFIG_BYTES) throw new BadRequestException(`Konfiguracja karty jest za duża (${Math.round(size / 1024)} kB).`);
    const { config, problems } = normalizeCardConfig(dto.config);
    const enabled = dto.enabled === true;
    const current = (await this.db.eventCard.findUnique({ where: { instanceId } })) as CardRow | null;
    const currentRev = Number(current?.rev ?? 0);
    if (rev !== currentRev) throw new ConflictException(CARD_CONFLICT_MESSAGE);
    if (!current) {
      try {
        await this.db.eventCard.create({ data: { instanceId, enabled, config, rev: 1, updatedBy: actor ?? null } });
      } catch (e) {
        if ((e as { code?: string })?.code === 'P2002') throw new ConflictException(CARD_CONFLICT_MESSAGE);
        throw e;
      }
    } else {
      const upd = (await this.db.eventCard.updateMany({
        where: { instanceId, rev: currentRev },
        data: { enabled, config, rev: { increment: 1 }, updatedBy: actor ?? null },
      })) as { count: number };
      if (upd.count !== 1) throw new ConflictException(CARD_CONFLICT_MESSAGE);
    }
    this.logger.log(`Zapisano kartę uczestnika eventu ${instanceId} (rev ${currentRev + 1}, włączona: ${enabled}) — ${actor ?? '?'}`);
    return { ...this.configView((await this.db.eventCard.findUnique({ where: { instanceId } })) as CardRow | null), problems };
  }

  /** Pełna karta zgłoszenia w panelu (paszporty zamaskowane). */
  async getAdmin(registrationId: string) {
    const reg = await this.loadReg({ id: registrationId });
    const settings = await readCardSettings(this.prisma, reg.instanceId, this.logger);
    const parts = await this.loadParts(reg.id);
    const cfg = settings.config;
    const endDate = warsawDate(reg.instance.endsAt);
    const st = this.state(reg, parts.legs, parts.docs);
    const docBy = new Map(parts.docs.map((d) => [d.participantId, d]));
    const log = (await this.db.cardChangeLog.findMany({ where: { registrationId: reg.id }, orderBy: { createdAt: 'desc' }, take: 100 })) as Array<Record<string, unknown>>;
    return {
      enabled: settings.enabled,
      config: cfg,
      eventEnd: endDate,
      dueState: cardDueState(cfg),
      completeness: cardCompleteness(cfg, st),
      flags: cardAdminFlags(cfg, st),
      roomLabel: reg.roomLabel,
      roomVisibleToGuest: roomVisibleToGuest(cfg),
      citizenshipSuggested: this.regCountry(reg),
      people: reg.participants.map((p) => {
        const d = docBy.get(p.id);
        return {
          participantId: p.id,
          name: personName(p),
          child: p.type === 'CHILD',
          age: p.age,
          citizenship: p.citizenship ?? null,
          passportRequested: p.passportRequested ?? null,
          needsPassport: needsPassport(p, cfg),
          passport: d
            ? {
                masked: maskPassport(d.numberLast4),
                issuingCountry: d.issuingCountry,
                expiresOn: d.expiresOn,
                nameAsInDoc: d.nameAsInDoc,
                birthDate: d.birthDate,
                expiresBeforeEvent: passportExpiresBeforeEvent(d.expiresOn, endDate),
                updatedBy: d.updatedBy,
                updatedAt: d.updatedAt.toISOString(),
              }
            : null,
          dietary: p.dietary,
          dietStatus: cleanDietStatus(p.dietStatus),
          dietReviewNote: p.dietReviewNote ?? null,
          dietReviewedBy: p.dietReviewedBy ?? null,
          dietReviewedAt: p.dietReviewedAt ? p.dietReviewedAt.toISOString() : null,
        };
      }),
      legs: parts.legs.map((l) => ({ ...legOut(l), transportNote: l.transportNote, updatedBy: l.updatedBy, updatedAt: l.updatedAt.toISOString() })),
      notes: parts.notes.map((n) => ({
        id: n.id, participantId: n.participantId, body: n.body, visibility: n.visibility, showAtDesk: n.showAtDesk, pinned: n.pinned,
        readByGuestAt: n.readByGuestAt?.toISOString() ?? null, createdBy: n.createdBy, createdAt: n.createdAt.toISOString(), updatedAt: n.updatedAt.toISOString(),
      })),
      log: log.map((r) => ({ ...r, createdAt: (r.createdAt as Date).toISOString() })),
    };
  }

  async putTravelAdmin(registrationId: string, dto: { legs?: unknown }, actor: string) {
    const reg = await this.loadReg({ id: registrationId });
    const settings = await readCardSettings(this.prisma, reg.instanceId, this.logger);
    await this.replaceLegs(reg, settings.config, dto?.legs, actor);
    return this.getAdmin(registrationId);
  }

  /** Stan prośby o transport i notatka organizatora (np. „przekazano do partnera 3.06”). */
  async patchLeg(legId: string, dto: { transportHelp?: unknown; transportNote?: unknown }, actor: string) {
    const leg = (await this.db.travelLeg.findUnique({ where: { id: legId } })) as LegRow | null;
    if (!leg) throw new NotFoundException('Odcinek podróży nie istnieje.');
    const data: Record<string, unknown> = { updatedBy: actor };
    if (dto?.transportHelp !== undefined) {
      if (!['NONE', 'REQUESTED', 'HANDLED'].includes(String(dto.transportHelp))) throw new BadRequestException('Niepoprawny stan prośby o transport.');
      data.transportHelp = dto.transportHelp;
    }
    if (dto?.transportNote !== undefined) {
      data.transportNote = typeof dto.transportNote === 'string' ? dto.transportNote.trim().slice(0, 500) || null : null;
    }
    await this.db.travelLeg.update({ where: { id: legId }, data });
    const reg = await this.prisma.registration.findUnique({ where: { id: leg.registrationId }, select: { instanceId: true } });
    if (reg) await this.log({ instanceId: reg.instanceId, registrationId: leg.registrationId, section: 'TRAVEL', action: 'TRANSPORT_STATUS', actor, detail: { legId, transportHelp: data.transportHelp ?? leg.transportHelp } });
    return this.getAdmin(leg.registrationId);
  }

  private async personAdmin(participantId: string) {
    const p = await this.prisma.participant.findUnique({ where: { id: participantId }, select: { registrationId: true } });
    if (!p) throw new NotFoundException('Uczestnik nie istnieje.');
    const reg = await this.loadReg({ id: p.registrationId });
    return { reg, person: this.person(reg, participantId) };
  }

  /** Admin: obywatelstwo, wyjątek paszportu, dieta i jej akceptacja. */
  async patchPersonAdmin(participantId: string, dto: Record<string, unknown>, actor: string) {
    const { reg, person: p } = await this.personAdmin(participantId);
    const settings = await readCardSettings(this.prisma, reg.instanceId, this.logger);
    const data: Record<string, unknown> = {};
    if ('citizenship' in dto) {
      const c = dto.citizenship === null || dto.citizenship === '' ? null : cleanCitizenship(dto.citizenship);
      if (dto.citizenship && !c) throw new BadRequestException('Niepoprawny kraj obywatelstwa.');
      data.citizenship = c;
    }
    if ('passportRequested' in dto) {
      data.passportRequested = dto.passportRequested === true ? true : dto.passportRequested === false ? false : null;
    }
    let dietary = p.dietary;
    if ('dietary' in dto) {
      dietary = typeof dto.dietary === 'string' ? dto.dietary.replace(/\s+/g, ' ').trim().slice(0, MAX_DIET) || null : null;
      data.dietary = dietary;
      if (dietary !== p.dietary) {
        data.dietStatus = nextDietStatus(p.dietary, dietary, p.dietStatus, settings.config.diets.review, 'admin', dto.dietStatus === 'ACCEPTED');
      }
    }
    if ('dietStatus' in dto) {
      const s = dto.dietStatus === null ? null : cleanDietStatus(dto.dietStatus);
      if (dto.dietStatus !== null && !s) throw new BadRequestException('Niepoprawny status diety.');
      data.dietStatus = dietary ? s : null;
      data.dietReviewedBy = actor;
      data.dietReviewedAt = new Date();
    }
    if ('dietReviewNote' in dto) {
      data.dietReviewNote = typeof dto.dietReviewNote === 'string' ? dto.dietReviewNote.trim().slice(0, 500) || null : null;
    }
    if (!Object.keys(data).length) return this.getAdmin(reg.id);
    await this.db.participant.update({ where: { id: p.id }, data });
    await this.log({
      instanceId: reg.instanceId, registrationId: reg.id, participantId: p.id, section: 'dietStatus' in data || 'dietary' in data ? 'DIET' : 'CITIZENSHIP',
      action: 'ADMIN_EDIT', actor, detail: { fields: Object.keys(data).filter((k) => !k.startsWith('dietReviewed')), dietStatus: data.dietStatus },
    });
    return this.getAdmin(reg.id);
  }

  /** Zbiorcza akceptacja diet (kolejka „Diety do akceptacji”). Tylko osoby tego eventu, z wpisaną dietą. */
  async acceptDiets(instanceId: string, dto: { participantIds?: unknown }, actor: string) {
    const ids = Array.isArray(dto?.participantIds) ? dto.participantIds.filter((x): x is string => typeof x === 'string').slice(0, 1000) : [];
    if (!ids.length) throw new BadRequestException('Brak osób do akceptacji.');
    const res = (await this.db.participant.updateMany({
      where: { id: { in: ids }, registration: { instanceId }, dietary: { not: null } },
      data: { dietStatus: 'ACCEPTED', dietReviewedBy: actor, dietReviewedAt: new Date() },
    })) as { count: number };
    this.logger.log(`Event ${instanceId}: zaakceptowano diety ${res.count} os. — ${actor}`);
    return { accepted: res.count };
  }

  async putPassportAdmin(participantId: string, dto: unknown, actor: string) {
    const { reg, person } = await this.personAdmin(participantId);
    const settings = await readCardSettings(this.prisma, reg.instanceId, this.logger);
    await this.savePassport(reg, settings.config, person, dto, actor, false);
    return this.getAdmin(reg.id);
  }

  async deletePassportAdmin(participantId: string, actor: string) {
    const { reg, person } = await this.personAdmin(participantId);
    await this.db.participantDocument.deleteMany({ where: { participantId: person.id } });
    await this.log({ instanceId: reg.instanceId, registrationId: reg.id, participantId: person.id, section: 'DOCUMENT', action: 'DELETED', actor });
    return this.getAdmin(reg.id);
  }

  /** Pełny numer paszportu — tylko SUPER_ADMIN / ADMIN, każde odsłonięcie w dzienniku. */
  async revealPassport(participantId: string, user: { email?: string; role?: string } | undefined) {
    if (!user?.role || !REVEAL_ROLES.includes(user.role)) {
      throw new ForbiddenException('Pełny numer paszportu może zobaczyć tylko administrator (rola ADMIN).');
    }
    const { reg, person } = await this.personAdmin(participantId);
    const doc = (await this.db.participantDocument.findUnique({ where: { participantId: person.id } })) as DocRow | null;
    if (!doc) throw new NotFoundException('Brak zapisanego paszportu.');
    let number: string;
    try {
      number = decryptCardValue(doc.numberEnc, this.cardKey(), person.id);
    } catch (e) {
      if (e instanceof ServiceUnavailableException) throw e;
      this.logger.error(`Paszport uczestnika ${person.id}: odszyfrowanie nieudane (${(e as Error).message}).`);
      throw new ConflictException('Nie udało się odczytać numeru (inny klucz CARD_DATA_KEY albo uszkodzone dane). Poproś gościa o ponowne wpisanie.');
    }
    await this.log({ instanceId: reg.instanceId, registrationId: reg.id, participantId: person.id, section: 'DOC_REVEAL', action: 'REVEAL', actor: user.email ?? '?' });
    return { number };
  }

  // ── notatki ─────────────────────────────────────────────────────────────────────────────

  private cleanNote(dto: Record<string, unknown>, partial: boolean) {
    const data: Record<string, unknown> = {};
    if (!partial || 'body' in dto) {
      const body = typeof dto.body === 'string' ? dto.body.replace(/\r\n?/g, '\n').trim().slice(0, MAX_NOTE) : '';
      if (!body) throw new BadRequestException('Notatka jest pusta.');
      data.body = body;
    }
    if (!partial || 'visibility' in dto) data.visibility = dto.visibility === 'GUEST' ? 'GUEST' : 'INTERNAL';
    if (!partial || 'showAtDesk' in dto) data.showAtDesk = dto.showAtDesk === true;
    if (!partial || 'pinned' in dto) data.pinned = dto.pinned === true;
    return data;
  }

  async addNote(registrationId: string, dto: Record<string, unknown>, actor: string) {
    const reg = await this.loadReg({ id: registrationId });
    const data = this.cleanNote(dto ?? {}, false);
    const participantId = typeof dto?.participantId === 'string' && reg.participants.some((p) => p.id === dto.participantId) ? dto.participantId : null;
    await this.db.registrationNote.create({ data: { registrationId: reg.id, participantId, createdBy: actor, ...data } });
    await this.log({ instanceId: reg.instanceId, registrationId: reg.id, section: 'NOTE', action: 'ADDED', actor, detail: { visibility: data.visibility } });
    return this.getAdmin(reg.id);
  }

  async patchNote(noteId: string, dto: Record<string, unknown>, actor: string) {
    const note = (await this.db.registrationNote.findUnique({ where: { id: noteId } })) as NoteRow | null;
    if (!note) throw new NotFoundException('Notatka nie istnieje.');
    const data = this.cleanNote(dto ?? {}, true);
    // Zmiana treści notatki dla gościa = gość ma ją przeczytać ponownie.
    if ('body' in data && (data.visibility ?? note.visibility) === 'GUEST') data.readByGuestAt = null;
    await this.db.registrationNote.update({ where: { id: noteId }, data });
    const reg = await this.prisma.registration.findUnique({ where: { id: note.registrationId }, select: { instanceId: true } });
    if (reg) await this.log({ instanceId: reg.instanceId, registrationId: note.registrationId, section: 'NOTE', action: 'EDITED', actor });
    return this.getAdmin(note.registrationId);
  }

  async deleteNote(noteId: string, actor: string) {
    const note = (await this.db.registrationNote.findUnique({ where: { id: noteId } })) as NoteRow | null;
    if (!note) throw new NotFoundException('Notatka nie istnieje.');
    await this.db.registrationNote.delete({ where: { id: noteId } });
    const reg = await this.prisma.registration.findUnique({ where: { id: note.registrationId }, select: { instanceId: true } });
    if (reg) await this.log({ instanceId: reg.instanceId, registrationId: note.registrationId, section: 'NOTE', action: 'DELETED', actor });
    return this.getAdmin(note.registrationId);
  }

  // ── zestawienia eventu ──────────────────────────────────────────────────────────────────

  /**
   * Przegląd kart eventu: kompletność i flagi per zgłoszenie (kolumna listy, „Kompletność kart”, kolejka diet)
   * oraz oś przyjazdów i wyjazdów (D8). Bez danych paszportów (tylko „jest / brak”).
   */
  async overview(instanceId: string) {
    await this.assertInstance(instanceId);
    const settings = await readCardSettings(this.prisma, instanceId, this.logger);
    const cfg = settings.config;
    const regs = (await this.prisma.registration.findMany({
      where: { instanceId },
      include: { participants: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
      orderBy: { createdAt: 'asc' },
    })) as unknown as Array<Omit<RegRow, 'instance'> & { createdAt: Date }>;
    const ids = regs.map((r) => r.id);
    const [legs, docs] = await Promise.all([
      this.db.travelLeg.findMany({ where: { registrationId: { in: ids } } }) as Promise<LegRow[]>,
      this.db.participantDocument.findMany({ where: { registrationId: { in: ids } }, select: { participantId: true, registrationId: true } }) as Promise<DocRow[]>,
    ]);
    const legsBy = new Map<string, LegRow[]>();
    for (const l of legs) legsBy.set(l.registrationId, [...(legsBy.get(l.registrationId) ?? []), l]);
    const docsBy = new Map<string, DocRow[]>();
    for (const d of docs) docsBy.set(d.registrationId, [...(docsBy.get(d.registrationId) ?? []), d]);
    const rows = regs.map((r) => {
      const st = this.state(r as unknown as RegRow, legsBy.get(r.id) ?? [], docsBy.get(r.id) ?? []);
      const c = (r.contact ?? {}) as { firstName?: string; lastName?: string; email?: string; phone?: string };
      return {
        id: r.id,
        status: r.status,
        locale: r.locale,
        registrant: `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim(),
        email: c.email ?? '',
        completeness: cardCompleteness(cfg, st),
        flags: cardAdminFlags(cfg, st),
        people: st.participants.map((p) => ({
          id: p.id,
          name: personName(r.participants.find((x) => x.id === p.id) as PersonRow),
          dietary: p.dietary,
          dietStatus: cleanDietStatus(p.dietStatus),
          citizenship: p.citizenship,
          needsPassport: needsPassport(p, cfg),
          hasPassport: p.hasPassport,
        })),
      };
    });
    const arrivals = arrivalRows(regs.map((r) => ({
      id: r.id,
      status: r.status,
      contact: r.contact as { firstName?: string; lastName?: string; phone?: string },
      participants: r.participants,
      legs: (legsBy.get(r.id) ?? []).map(legOut),
    })));
    return { enabled: settings.enabled, config: cfg, dueState: cardDueState(cfg), registrations: rows, arrivals };
  }
}
