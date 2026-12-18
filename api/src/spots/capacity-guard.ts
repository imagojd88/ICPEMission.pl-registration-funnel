import { ConflictException } from '@nestjs/common';
import {
  EVENT_FULL_CODE, capacityDecision, capacityState, eventFullMessage, reservedSpots, spotEntryOnList, spotEntryPeople, spotEntryState,
  type CapacityState,
} from '../shared';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any;

/** Pola instancji potrzebne do limitu miejsc. */
export interface CapacityInstance {
  id: string;
  capacity?: number | null;
  hardCapacity?: boolean | null;
}

/** Czy event ma TWARDY limit miejsc (pole wyboru włączone i `capacity` > 0). */
export function hasHardCapacity(inst: { capacity?: number | null; hardCapacity?: boolean | null } | null | undefined): boolean {
  return !!inst && inst.hardCapacity === true && Number(inst.capacity) > 0;
}

/**
 * Zajęte miejsca (OSOBY) — ta sama definicja co `EventsService.takenSpots` i licznik ekranu na żywo:
 * uczestnicy zgłoszeń poza `CANCELLED` i `WAITLIST`; zgłoszenie bez listy osób = 1.
 * `excludeRegistrationId` — własne zgłoszenie przy edycji / przywracaniu.
 */
export async function takenSpots(db: Db, instanceId: string, excludeRegistrationId?: string): Promise<number> {
  const regs = (await db.registration.findMany({
    where: {
      instanceId,
      status: { notIn: ['CANCELLED', 'WAITLIST'] },
      ...(excludeRegistrationId ? { id: { not: excludeRegistrationId } } : {}),
    },
    select: { _count: { select: { participants: true } } },
  })) as Array<{ _count: { participants: number } }>;
  return regs.reduce((s, r) => s + Math.max(1, r._count.participants), 0);
}

export interface SpotEntryBrief {
  id: string;
  token: string;
  status: string;
  inviteExpiresAt: Date | null;
  adults: number;
  children: number;
}

/** Wpisy listy oczekujących, które mogą mieć znaczenie dla limitu (czekające i zaproszone). */
export async function openSpotEntries(db: Db, instanceId: string): Promise<SpotEntryBrief[]> {
  return (await db.spotWaitlistEntry.findMany({
    where: { instanceId, status: { in: ['WAITING', 'INVITED'] } },
    select: { id: true, token: true, status: true, inviteExpiresAt: true, adults: true, children: true },
  })) as SpotEntryBrief[];
}

/**
 * Stan limitu eventu: zajęte, zarezerwowane dla zaproszonych (tylko ważne zaproszenia), wolne.
 * Przy limicie miękkim / braku limitu nie czyta listy oczekujących (rezerwacje = 0, jak przed zmianą).
 */
export async function instanceCapacityState(
  db: Db,
  inst: CapacityInstance,
  opts: { excludeRegistrationId?: string; now?: number } = {},
): Promise<CapacityState & { waiting: number }> {
  const now = opts.now ?? Date.now();
  const taken = await takenSpots(db, inst.id, opts.excludeRegistrationId);
  if (!hasHardCapacity(inst)) return { ...capacityState({ capacity: inst.capacity, hardCapacity: false, taken }), waiting: 0 };
  const entries = await openSpotEntries(db, inst.id);
  return {
    ...capacityState({ capacity: inst.capacity, hardCapacity: true, taken, reserved: reservedSpots(entries, now) }),
    waiting: entries.filter((e) => spotEntryOnList(e, now)).length,
  };
}

/** Publiczne liczby do `GET /r/:slug` (bez żadnych danych osób): miejsca zarezerwowane dla zaproszonych. */
export async function publicSpotsReserved(db: Db, inst: CapacityInstance): Promise<number> {
  if (!hasHardCapacity(inst)) return 0;
  return reservedSpots(await openSpotEntries(db, inst.id), Date.now());
}

/**
 * TWARDY LIMIT MIEJSC — rzuca 409 (`code: 'EVENT_FULL'`, `available`, `requested`), gdy zgłoszenie na `requested`
 * osób nie mieści się w limicie. Limit miękki → nic nie robi (żadnego zapytania do bazy).
 *
 * `waitlistToken` — osobisty link z zaproszenia z listy oczekujących: miejsca zarezerwowane dla TEGO wpisu
 * (ważne zaproszenie) są jego własne. Zwraca id wpisu, z którego rezerwacji skorzystano (albo null).
 *
 * Samo wywołanie NIE chroni przed wyścigiem. Wiążące sprawdzenie robi się W TRANSAKCJI, po `lockInstanceStock`
 * (jedna blokada na event — wspólna z pokojami i dodatkami), podając klienta transakcji jako `db`.
 */
export async function assertCapacity(
  db: Db,
  inst: CapacityInstance,
  requested: number,
  opts: { lng?: string; waitlistToken?: string | null; excludeRegistrationId?: string } = {},
): Promise<{ entryId: string | null }> {
  if (!hasHardCapacity(inst)) return { entryId: null };
  const now = Date.now();
  const [taken, entries] = await Promise.all([takenSpots(db, inst.id, opts.excludeRegistrationId), openSpotEntries(db, inst.id)]);
  const token = typeof opts.waitlistToken === 'string' && opts.waitlistToken ? opts.waitlistToken : null;
  const own = token ? entries.find((e) => e.token === token && spotEntryState(e, now) === 'invited') ?? null : null;
  const ownPeople = own ? spotEntryPeople(own) : 0;
  const state = capacityState({ capacity: inst.capacity, hardCapacity: true, taken, reserved: reservedSpots(entries, now) - ownPeople });
  const d = capacityDecision(state, requested, ownPeople);
  if (!d.ok) {
    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      message: eventFullMessage(opts.lng, d.available, d.requested),
      code: EVENT_FULL_CODE,
      available: d.available,
      requested: d.requested,
      waitlist: true,
    });
  }
  return { entryId: own?.id ?? null };
}

/**
 * Po udanym zapisie (w tej samej transakcji): wpis z listy oczekujących, z którego zaproszenia skorzystano,
 * oraz każdy otwarty wpis tej samej osoby (ten sam e-mail) przechodzi na `REGISTERED` — rezerwacja znika,
 * bo jej miejsce zajęło prawdziwe zgłoszenie.
 */
export async function closeSpotEntriesAfterRegistration(
  db: Db,
  instanceId: string,
  registrationId: string,
  opts: { entryId?: string | null; email?: string | null },
): Promise<void> {
  const email = typeof opts.email === 'string' ? opts.email.trim().toLowerCase() : '';
  const or: Array<Record<string, unknown>> = [];
  if (opts.entryId) or.push({ id: opts.entryId });
  if (email) or.push({ email });
  if (!or.length) return;
  await db.spotWaitlistEntry.updateMany({
    where: { instanceId, status: { in: ['WAITING', 'INVITED'] }, OR: or },
    data: { status: 'REGISTERED', registrationId, inviteExpiresAt: null, closedAt: new Date() },
  });
}
