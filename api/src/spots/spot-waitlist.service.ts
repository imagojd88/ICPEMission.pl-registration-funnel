import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { publicAppUrl } from '../invitations/guest-invite-config';
import { lockInstanceStock } from '../registrations/addon-stock';
import {
  SPOTS_AVAILABLE_CODE, capacityDecision, capacityLabel, cleanInviteHours, cleanSpotJoin, inviteExpiry, overLimitBy,
  spotEntryPeople, spotEntryState, spotInviteMail, spotJoinedMail, spotMailLang, type SpotLang,
} from '../shared';
import { hasHardCapacity, instanceCapacityState } from './capacity-guard';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

interface EntryRow {
  id: string; instanceId: string; firstName: string; lastName: string; email: string; countryCode: string | null;
  phone: string | null; note: string | null; adults: number; children: number; locale: string; token: string; status: string;
  invitedAt: Date | null; inviteExpiresAt: Date | null; inviteCount: number; invitedBy: string | null; registrationId: string | null;
  source: string; mailStatus: string | null; closedAt: Date | null; createdAt: Date;
}

interface InstRow {
  id: string; status: string; capacity: number | null; hardCapacity?: boolean | null; waitlistInviteHours?: number | null;
  registrationOpensAt: Date | null; title: unknown;
  series?: { type?: string | null; page?: { slug?: string | null } | null } | null;
}

const INSTANCE_SELECT = {
  id: true, status: true, capacity: true, hardCapacity: true, waitlistInviteHours: true, registrationOpensAt: true, title: true,
  series: { select: { type: true, page: { select: { slug: true } } } },
};

const JOIN_ERRORS: Record<string, string> = {
  name: 'Podaj imię i nazwisko.',
  email: 'Podaj poprawny adres e-mail.',
  country: 'Wybierz kraj zamieszkania.',
  people: 'Podaj liczbę osób (co najmniej jedna osoba dorosła).',
  consent: 'Potrzebna jest zgoda na przetwarzanie danych osobowych.',
};

/** Tytuł eventu w języku maila; brak → EN, potem PL. */
function titleIn(title: unknown, lang: SpotLang): string {
  if (typeof title === 'string') return title;
  const m = (title ?? {}) as Record<string, string>;
  const order = lang === 'pl' ? ['pl', 'en'] : [lang, 'en', 'pl'];
  for (const k of order) if (typeof m[k] === 'string' && m[k].trim()) return m[k];
  return Object.values(m).find((v) => typeof v === 'string' && v.trim()) ?? 'Event';
}

/** „18 stycznia 2027, 10:00” w czasie polskim, w języku gościa. */
function untilText(d: Date, lang: SpotLang): string {
  const loc = { pl: 'pl-PL', en: 'en-GB', it: 'it-IT', ko: 'ko-KR', zh: 'zh-CN' }[lang];
  return d.toLocaleString(loc, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Europe/Warsaw' });
}

/**
 * „Lista oczekujących (komplet miejsc)” — działa tylko przy TWARDYM limicie miejsc (`EventInstance.hardCapacity`).
 *
 *  - gość zapisuje się, gdy jego grupa nie mieści się w wolnych miejscach (komplet albo grupa większa niż wolne);
 *  - zwolnione miejsce NIE przechodzi samo: admin klika „Zaproś do rejestracji” → mail z osobistym linkiem,
 *    a na czas ważności zaproszenia liczba osób wpisu jest REZERWOWANA (liczy się do limitu);
 *  - wygaśnięcie nie wymaga automatu: wpis `INVITED` z terminem w przeszłości jest traktowany jak „czeka,
 *    zaproszenie wygasło” (`spotEntryState`), a jego rezerwacja przestaje się liczyć;
 *  - zaproszenie i rejestracja z linku biorą tę samą blokadę eventu co pokoje i dodatki (`lockInstanceStock`).
 *
 * To NIE jest lista zainteresowanych przed otwarciem zapisów (`WaitlistService`) ani status zgłoszenia WAITLIST.
 */
@Injectable()
export class SpotWaitlistService {
  private readonly logger = new Logger('SpotWaitlist');

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: NotificationsService,
  ) {}

  private get db(): Db {
    return this.prisma as Db;
  }

  private entryLink(slug: string, token: string, extra = ''): string {
    return `${publicAppUrl()}/r/${encodeURIComponent(slug)}?wl=${encodeURIComponent(token)}${extra}`;
  }

  private async instance(instanceId: string): Promise<InstRow> {
    const inst = (await this.db.eventInstance.findUnique({ where: { id: instanceId }, select: INSTANCE_SELECT })) as InstRow | null;
    if (!inst) throw new NotFoundException('Event not found');
    return inst;
  }

  // ── Publiczne ─────────────────────────────────────────────────────────────

  /**
   * `POST /spot-waitlist` — zapis na listę. Odpowiedź nigdy nie zdradza, czy adres już był na liście,
   * ani pozycji na liście (kolejność może się zmieniać).
   */
  async join(dto: unknown) {
    const raw = (dto ?? {}) as Record<string, unknown>;
    const instanceId = typeof raw.instanceId === 'string' ? raw.instanceId : '';
    const clean = cleanSpotJoin(raw);
    if (!instanceId) throw new BadRequestException('Brak wydarzenia.');
    if (!clean.ok) throw new BadRequestException({ statusCode: 400, error: 'Bad Request', message: JOIN_ERRORS[clean.error], field: clean.error });
    const inst = await this.instance(instanceId);
    if (inst.status !== 'OPEN' || inst.series?.type === 'INVITE' || !hasHardCapacity(inst)) {
      throw new BadRequestException('Lista oczekujących nie jest dostępna dla tego wydarzenia.');
    }
    if (inst.registrationOpensAt && inst.registrationOpensAt.getTime() > Date.now()) {
      throw new BadRequestException('Zapisy na to wydarzenie jeszcze się nie rozpoczęły.');
    }
    const data = clean.data;
    const people = data.adults + data.children;
    // Lista jest dla tych, którzy się NIE mieszczą: komplet albo grupa większa niż liczba wolnych miejsc.
    const state = await instanceCapacityState(this.db, inst);
    if (capacityDecision(state, people).ok) {
      throw new ConflictException({
        statusCode: 409, error: 'Conflict', code: SPOTS_AVAILABLE_CODE, available: state.free ?? 0,
        message: 'Są wolne miejsca — można zarejestrować się od razu.',
      });
    }
    const fields = {
      firstName: data.firstName, lastName: data.lastName, countryCode: data.countryCode, phone: data.phone, note: data.note,
      adults: data.adults, children: data.children, locale: data.locale,
    };
    const existing = (await this.db.spotWaitlistEntry.findUnique({
      where: { instanceId_email: { instanceId, email: data.email } },
    })) as EntryRow | null;
    let entry: EntryRow;
    if (!existing) {
      try {
        entry = (await this.db.spotWaitlistEntry.create({
          data: { instanceId, email: data.email, ...fields, token: randomBytes(24).toString('base64url'), status: 'WAITING', source: 'GUEST', consentAt: new Date() },
        })) as EntryRow;
      } catch (e) {
        // Dwa równoczesne zapisy tego samego adresu: drugi trafia na unikalność (instanceId, email) — wpis już jest.
        if ((e as { code?: string })?.code !== 'P2002') throw e;
        return { ok: true as const };
      }
    } else {
      const st = spotEntryState(existing, Date.now());
      // Ważne zaproszenie: niczego nie zmieniamy (rezerwacja jest policzona na dotychczasową liczbę osób).
      if (st === 'invited') return { ok: true as const };
      entry = (await this.db.spotWaitlistEntry.update({
        where: { id: existing.id },
        data: st === 'waiting' || st === 'expired'
          // Wpis czeka: aktualizujemy dane, miejsce w kolejce zostaje.
          ? { ...fields, consentAt: new Date() }
          // Wpis zakończony (zarejestrowany, wypisany, usunięty): nowy zapis na końcu kolejki.
          : { ...fields, status: 'WAITING', createdAt: new Date(), consentAt: new Date(), invitedAt: null, inviteExpiresAt: null, registrationId: null, closedAt: null, source: 'GUEST' },
      })) as EntryRow;
    }
    void this.sendJoined(entry, inst);
    return { ok: true as const };
  }

  private async sendJoined(entry: EntryRow, inst: InstRow): Promise<void> {
    const slug = inst.series?.page?.slug;
    if (!slug) return;
    const lang = spotMailLang(entry.locale);
    let status: string;
    try {
      status = await this.mail.sendMail({
        to: entry.email,
        type: 'SPOT_WAITLIST_JOINED',
        locale: entry.locale,
        data: {
          mail: spotJoinedMail(lang, {
            firstName: entry.firstName, eventTitle: titleIn(inst.title, lang), adults: entry.adults, children: entry.children,
            link: this.entryLink(slug, entry.token),
          }),
        },
      });
    } catch (e) {
      this.logger.warn(`Mail (lista oczekujących) ${entry.id}: ${(e as Error).message}`);
      status = 'FAILED';
    }
    await this.db.spotWaitlistEntry.update({ where: { id: entry.id }, data: { mailStatus: status } }).catch(() => undefined);
  }

  /** `GET /spot-waitlist/:token` — własny wpis gościa (osobisty link z maila). */
  async byToken(token: string) {
    const entry = (await this.db.spotWaitlistEntry.findUnique({ where: { token: String(token ?? '') } })) as EntryRow | null;
    if (!entry) throw new NotFoundException('Nie znaleziono wpisu.');
    const inst = await this.instance(entry.instanceId);
    const state = spotEntryState(entry, Date.now());
    return {
      state,
      instanceId: entry.instanceId,
      slug: inst.series?.page?.slug ?? null,
      eventTitle: inst.title,
      firstName: entry.firstName,
      lastName: entry.lastName,
      email: entry.email,
      phone: entry.phone,
      countryCode: entry.countryCode,
      adults: entry.adults,
      children: entry.children,
      people: spotEntryPeople(entry),
      locale: entry.locale,
      // Termin tylko przy ważnym zaproszeniu — do tej chwili miejsca są zarezerwowane.
      inviteExpiresAt: state === 'invited' && entry.inviteExpiresAt ? entry.inviteExpiresAt.toISOString() : null,
      serverTime: new Date().toISOString(),
    };
  }

  /** `POST /spot-waitlist/:token/leave` — gość wypisuje się sam (zwalnia też ewentualną rezerwację). Idempotentne. */
  async leave(token: string) {
    const entry = (await this.db.spotWaitlistEntry.findUnique({ where: { token: String(token ?? '') } })) as EntryRow | null;
    if (!entry) throw new NotFoundException('Nie znaleziono wpisu.');
    if (entry.status === 'WAITING' || entry.status === 'INVITED') {
      await this.db.spotWaitlistEntry.updateMany({
        where: { id: entry.id, status: { in: ['WAITING', 'INVITED'] } },
        data: { status: 'LEFT', inviteExpiresAt: null, closedAt: new Date() },
      });
      return { ok: true as const, state: 'left' as const };
    }
    return { ok: true as const, state: spotEntryState(entry, Date.now()) };
  }

  // ── Panel ─────────────────────────────────────────────────────────────────

  /**
   * `GET /admin/instances/:id/spot-waitlist` — stan limitu + lista (kolejność zgłoszeń).
   * `withLinks` (tylko zalogowany admin): osobiste linki wpisów — żeby dało się je przekazać ręcznie, gdy mail nie doszedł.
   */
  async list(instanceId: string, withLinks: boolean) {
    const inst = await this.instance(instanceId);
    const now = Date.now();
    const [state, rows] = await Promise.all([
      instanceCapacityState(this.db, inst, { now }),
      this.db.spotWaitlistEntry.findMany({ where: { instanceId }, orderBy: { createdAt: 'asc' } }) as Promise<EntryRow[]>,
    ]);
    const slug = inst.series?.page?.slug ?? null;
    const entries = rows.map((e) => {
      const st = spotEntryState(e, now);
      return {
        id: e.id, state: st, status: e.status,
        firstName: e.firstName, lastName: e.lastName, email: e.email, phone: e.phone, countryCode: e.countryCode, note: e.note,
        adults: e.adults, children: e.children, people: spotEntryPeople(e), locale: e.locale, source: e.source,
        createdAt: e.createdAt.toISOString(),
        invitedAt: e.invitedAt ? e.invitedAt.toISOString() : null,
        inviteExpiresAt: e.inviteExpiresAt ? e.inviteExpiresAt.toISOString() : null,
        inviteCount: e.inviteCount, invitedBy: e.invitedBy, registrationId: e.registrationId, mailStatus: e.mailStatus,
        closedAt: e.closedAt ? e.closedAt.toISOString() : null,
        ...(withLinks && slug && (st === 'waiting' || st === 'expired' || st === 'invited') ? { link: this.entryLink(slug, e.token) } : {}),
      };
    });
    const onList = entries.filter((e) => e.state === 'waiting' || e.state === 'expired');
    const invited = entries.filter((e) => e.state === 'invited');
    return {
      instanceId,
      hardCapacity: hasHardCapacity(inst),
      inviteHours: cleanInviteHours(inst.waitlistInviteHours),
      capacity: { ...state, label: capacityLabel(state) },
      counts: {
        waiting: onList.length,
        waitingPeople: onList.reduce((s, e) => s + e.people, 0),
        invited: invited.length,
        reservedSpots: state.reserved,
      },
      entries,
      serverTime: new Date(now).toISOString(),
    };
  }

  /** `POST /admin/instances/:id/spot-waitlist` — admin dopisuje osobę do listy (bez maila; zaprasza osobnym przyciskiem). */
  async adminAdd(instanceId: string, dto: unknown, actor: string) {
    const inst = await this.instance(instanceId);
    if (!hasHardCapacity(inst)) throw new BadRequestException('Lista oczekujących działa tylko przy włączonym twardym limicie miejsc („Edytuj event”).');
    const clean = cleanSpotJoin(dto, { requireConsent: false });
    if (!clean.ok) throw new BadRequestException(JOIN_ERRORS[clean.error]);
    const d = clean.data;
    const existing = (await this.db.spotWaitlistEntry.findUnique({ where: { instanceId_email: { instanceId, email: d.email } } })) as EntryRow | null;
    if (existing && (existing.status === 'WAITING' || existing.status === 'INVITED')) {
      throw new ConflictException('Ten adres e-mail jest już na liście oczekujących tego wydarzenia.');
    }
    const fields = {
      firstName: d.firstName, lastName: d.lastName, countryCode: d.countryCode, phone: d.phone, note: d.note,
      adults: d.adults, children: d.children, locale: d.locale, source: 'ADMIN', invitedBy: null as string | null,
    };
    const entry = existing
      ? await this.db.spotWaitlistEntry.update({
          where: { id: existing.id },
          data: { ...fields, status: 'WAITING', createdAt: new Date(), invitedAt: null, inviteExpiresAt: null, registrationId: null, closedAt: null },
        })
      : await this.db.spotWaitlistEntry.create({
          data: { instanceId, email: d.email, ...fields, token: randomBytes(24).toString('base64url'), status: 'WAITING' },
        });
    this.logger.log(`Lista oczekujących: wpis ${entry.id} dodany przez ${actor}`);
    return { ok: true as const, id: entry.id as string };
  }

  /**
   * `POST /admin/spot-waitlist/:id/invite` — „Zaproś do rejestracji”: rezerwuje tyle miejsc, ile osób ma wpis,
   * na `waitlistInviteHours` godzin i wysyła mail z osobistym linkiem.
   * Gdy rezerwacja przekroczyłaby limit: bez `force` nic się nie zmienia — odpowiedź `needsConfirm` z liczbą `overBy`.
   * Sprawdzenie i zapis w jednej transakcji z blokadą eventu (ta sama co przy zapisie zgłoszenia).
   */
  async invite(entryId: string, opts: { force?: boolean }, actor: string) {
    const first = (await this.db.spotWaitlistEntry.findUnique({ where: { id: entryId } })) as EntryRow | null;
    if (!first) throw new NotFoundException('Nie znaleziono wpisu.');
    const inst = await this.instance(first.instanceId);
    if (!hasHardCapacity(inst)) throw new BadRequestException('Zaproszenia z listy oczekujących działają tylko przy włączonym twardym limicie miejsc.');
    if (inst.status !== 'OPEN') throw new BadRequestException('Zapisy na to wydarzenie są zamknięte — zaproszenie nie pozwoliłoby się zarejestrować.');
    const slug = inst.series?.page?.slug;
    if (!slug) throw new BadRequestException('Wydarzenie nie ma strony zapisów (adresu).');

    const result = (await this.prisma.$transaction(async (txc: unknown) => {
      const tx = txc as Db;
      await lockInstanceStock(tx, inst.id);
      const entry = (await tx.spotWaitlistEntry.findUnique({ where: { id: entryId } })) as EntryRow | null;
      if (!entry) throw new NotFoundException('Nie znaleziono wpisu.');
      const now = Date.now();
      const st = spotEntryState(entry, now);
      if (st === 'invited') throw new ConflictException('Ta osoba ma już ważne zaproszenie. Żeby wysłać nowe, najpierw cofnij obecne.');
      if (st !== 'waiting' && st !== 'expired') throw new BadRequestException('Tego wpisu nie ma już na liście oczekujących.');
      const people = spotEntryPeople(entry);
      const state = await instanceCapacityState(tx, inst, { now });
      const overBy = overLimitBy(state, people);
      if (overBy > 0 && opts.force !== true) {
        return { needsConfirm: true as const, overBy, people, free: state.free ?? 0, label: capacityLabel(state) };
      }
      const expires = inviteExpiry(now, inst.waitlistInviteHours);
      const updated = (await tx.spotWaitlistEntry.update({
        where: { id: entryId },
        data: { status: 'INVITED', invitedAt: new Date(now), inviteExpiresAt: expires, inviteCount: { increment: 1 }, invitedBy: actor },
      })) as EntryRow;
      return { needsConfirm: false as const, entry: updated, expires, overBy };
    }, { maxWait: 10_000, timeout: 15_000 })) as
      | { needsConfirm: true; overBy: number; people: number; free: number; label: string }
      | { needsConfirm: false; entry: EntryRow; expires: Date; overBy: number };

    if (result.needsConfirm) {
      return {
        ok: false as const, needsConfirm: true as const, overBy: result.overBy,
        warning: `Wolnych miejsc: ${result.free}, a wpis ma ${result.people} os. Zaproszenie zarezerwuje miejsca ponad limit — to przekroczy limit o ${result.overBy}. (${result.label})`,
      };
    }
    const { entry, expires } = result;
    const lang = spotMailLang(entry.locale);
    const link = this.entryLink(slug, entry.token);
    let mailStatus: string;
    try {
      mailStatus = await this.mail.sendMail({
        to: entry.email,
        type: 'SPOT_WAITLIST_INVITE',
        locale: entry.locale,
        data: {
          mail: spotInviteMail(lang, {
            firstName: entry.firstName, eventTitle: titleIn(inst.title, lang), adults: entry.adults, children: entry.children,
            until: untilText(expires, lang), link, leaveLink: this.entryLink(slug, entry.token, '&leave=1'),
          }),
        },
      });
    } catch (e) {
      this.logger.warn(`Mail (zaproszenie z listy) ${entry.id}: ${(e as Error).message}`);
      mailStatus = 'FAILED';
    }
    await this.db.spotWaitlistEntry.update({ where: { id: entry.id }, data: { mailStatus } }).catch(() => undefined);
    return { ok: true as const, id: entry.id, inviteExpiresAt: expires.toISOString(), mail: mailStatus, link, overBy: result.overBy };
  }

  /** `POST /admin/spot-waitlist/:id/revoke` — cofa zaproszenie: rezerwacja znika, wpis wraca na listę (bez maila do gościa). */
  async revoke(entryId: string) {
    const upd = (await this.db.spotWaitlistEntry.updateMany({
      where: { id: entryId, status: 'INVITED' },
      data: { status: 'WAITING', inviteExpiresAt: null },
    })) as { count: number };
    if (!upd.count) {
      const e = await this.db.spotWaitlistEntry.findUnique({ where: { id: entryId }, select: { id: true } });
      if (!e) throw new NotFoundException('Nie znaleziono wpisu.');
      throw new BadRequestException('Ten wpis nie ma zaproszenia do cofnięcia.');
    }
    return { ok: true as const };
  }

  /** `POST /admin/spot-waitlist/:id/remove` — usuwa wpis z listy (zostaje w historii jako „usunięty”; bez maila do gościa). */
  async remove(entryId: string) {
    const upd = (await this.db.spotWaitlistEntry.updateMany({
      where: { id: entryId, status: { in: ['WAITING', 'INVITED'] } },
      data: { status: 'REMOVED', inviteExpiresAt: null, closedAt: new Date() },
    })) as { count: number };
    if (!upd.count) {
      const e = await this.db.spotWaitlistEntry.findUnique({ where: { id: entryId }, select: { id: true } });
      if (!e) throw new NotFoundException('Nie znaleziono wpisu.');
      throw new BadRequestException('Tego wpisu nie ma już na liście oczekujących.');
    }
    return { ok: true as const };
  }
}
