import { ConflictException } from '@nestjs/common';
import { lockInstanceStock } from '../registrations/addon-stock';
import {
  EVENT_FULL_CODE, capacityDecision, capacityState, eventFullMessage, priorityOnRelease, priorityRecipients, priorityWindow,
  publicCapacityState, reservedSpots, spotEntryOnList, spotEntryPeople, spotEntryState,
  type CapacityState, type PriorityRelease, type PriorityWindow,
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
  /** okno pierwszeństwa listy: kiedy wpis dostał mail „zwolniły się miejsca” */
  priorityNotifiedAt?: Date | null;
  createdAt?: Date;
}

/** Znaczniki okna pierwszeństwa listy na instancji — zawsze czytane ŚWIEŻO z bazy (pod blokadą: klientem transakcji). */
export interface PriorityFields {
  /** status eventu — okno otwiera się samo tylko przy otwartych zapisach */
  status?: string | null;
  waitlistPriority: boolean | null;
  waitlistPriorityHours: number | null;
  waitlistPriorityStartedAt: Date | null;
  waitlistPriorityUntil: Date | null;
}

const NO_PRIORITY: PriorityFields = { waitlistPriority: null, waitlistPriorityHours: null, waitlistPriorityStartedAt: null, waitlistPriorityUntil: null };

/**
 * Ustawienia i znaczniki okna pierwszeństwa. Obiekt instancji trzymany przez wołającego bywa wczytany PRZED blokadą
 * eventu, więc okno czytamy osobno — tym samym klientem, którym liczymy zajętość.
 */
export async function priorityFields(db: Db, instanceId: string): Promise<PriorityFields> {
  const row = (await db.eventInstance.findUnique({
    where: { id: instanceId },
    select: { status: true, waitlistPriority: true, waitlistPriorityHours: true, waitlistPriorityStartedAt: true, waitlistPriorityUntil: true },
  })) as PriorityFields | null;
  return row ?? NO_PRIORITY;
}

/** Wpisy listy oczekujących, które mogą mieć znaczenie dla limitu (czekające i zaproszone). */
export async function openSpotEntries(db: Db, instanceId: string): Promise<SpotEntryBrief[]> {
  return (await db.spotWaitlistEntry.findMany({
    where: { instanceId, status: { in: ['WAITING', 'INVITED'] } },
    select: { id: true, token: true, status: true, inviteExpiresAt: true, adults: true, children: true, priorityNotifiedAt: true, createdAt: true },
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

/**
 * Stan limitu RAZEM z oknem pierwszeństwa listy (tylko twardy limit; inaczej okno nieczynne i żadnego dodatkowego
 * zapytania). `state` to stan rzeczywisty (panel, admin); `publicState` — widziany przez zapis publiczny
 * (przy czynnym oknie wolne = 0).
 */
export async function instancePriorityState(
  db: Db,
  inst: CapacityInstance,
  opts: { excludeRegistrationId?: string; now?: number } = {},
): Promise<{ state: CapacityState & { waiting: number }; window: PriorityWindow; publicState: CapacityState; fields: PriorityFields; entries: SpotEntryBrief[] }> {
  const now = opts.now ?? Date.now();
  if (!hasHardCapacity(inst)) {
    const state = await instanceCapacityState(db, inst, opts);
    const window = priorityWindow({ state, waiting: 0, now });
    return { state, window, publicState: state, fields: NO_PRIORITY, entries: [] };
  }
  const [taken, entries, fields] = await Promise.all([takenSpots(db, inst.id, opts.excludeRegistrationId), openSpotEntries(db, inst.id), priorityFields(db, inst.id)]);
  const base = capacityState({ capacity: inst.capacity, hardCapacity: true, taken, reserved: reservedSpots(entries, now) });
  const waiting = entries.filter((e) => spotEntryOnList(e, now)).length;
  const window = priorityWindow({ state: base, waiting, startedAt: fields.waitlistPriorityStartedAt, until: fields.waitlistPriorityUntil, now });
  return { state: { ...base, waiting }, window, publicState: publicCapacityState(base, window), fields, entries };
}

/**
 * Publiczne liczby do `GET /r/:slug` (bez żadnych danych osób): miejsca zarezerwowane dla zaproszonych.
 * W trakcie okna pierwszeństwa listy doliczone są też wolne miejsca trzymane dla listy — publicznie event wygląda
 * wtedy jak komplet (lejek i strona eventu proponują listę oczekujących). `taken` — zajęte miejsca już policzone
 * przez wołającego (ta sama definicja co `takenSpots`).
 */
export async function publicSpotsReserved(db: Db, inst: CapacityInstance, taken?: number): Promise<number> {
  if (!hasHardCapacity(inst)) return 0;
  const now = Date.now();
  const [entries, fields, people] = await Promise.all([
    openSpotEntries(db, inst.id),
    priorityFields(db, inst.id),
    typeof taken === 'number' ? Promise.resolve(taken) : takenSpots(db, inst.id),
  ]);
  const state = capacityState({ capacity: inst.capacity, hardCapacity: true, taken: people, reserved: reservedSpots(entries, now) });
  const window = priorityWindow({
    state, waiting: entries.filter((e) => spotEntryOnList(e, now)).length,
    startedAt: fields.waitlistPriorityStartedAt, until: fields.waitlistPriorityUntil, now,
  });
  return publicCapacityState(state, window).reserved;
}

/**
 * TWARDY LIMIT MIEJSC — rzuca 409 (`code: 'EVENT_FULL'`, `available`, `requested`), gdy zgłoszenie na `requested`
 * osób nie mieści się w limicie. Limit miękki → nic nie robi (żadnego zapytania do bazy).
 *
 * `waitlistToken` — osobisty link z zaproszenia z listy oczekujących: miejsca zarezerwowane dla TEGO wpisu
 * (ważne zaproszenie) są jego własne. Zwraca id wpisu, z którego rezerwacji skorzystano (albo null).
 *
 * OKNO PIERWSZEŃSTWA LISTY (czynne: termin nie minął, są wolne miejsca, ktoś czeka): zapis bez linku z listy widzi
 * 0 wolnych miejsc (`EVENT_FULL`, komplet), a osoba z wpisem czekającym na liście (ten sam `waitlistToken`) może
 * zająć miejsca z puli — kto pierwszy, ten lepszy; grupa większa niż pula → `EVENT_FULL` z liczbą wolnych miejsc
 * i `listPriority: true`, wpis zostaje na liście. Zwracane `entryId` to wtedy jej wpis (zamykany po zapisie).
 * Okno nieczynne → dokładnie dotychczasowe zachowanie.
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
  const [taken, entries, fields] = await Promise.all([
    takenSpots(db, inst.id, opts.excludeRegistrationId), openSpotEntries(db, inst.id), priorityFields(db, inst.id),
  ]);
  const token = typeof opts.waitlistToken === 'string' && opts.waitlistToken ? opts.waitlistToken : null;
  const mine = token ? entries.find((e) => e.token === token) ?? null : null;
  const own = mine && spotEntryState(mine, now) === 'invited' ? mine : null;
  const ownPeople = own ? spotEntryPeople(own) : 0;
  const state = capacityState({ capacity: inst.capacity, hardCapacity: true, taken, reserved: reservedSpots(entries, now) - ownPeople });
  // Okno liczone ze stanu BEZ własnej rezerwacji zaproszonego (jego miejsca nie należą do puli) — przy braku
  // zaproszenia to po prostu stan rzeczywisty.
  const window = priorityWindow({
    state: own ? capacityState({ capacity: inst.capacity, hardCapacity: true, taken, reserved: reservedSpots(entries, now) }) : state,
    waiting: entries.filter((e) => spotEntryOnList(e, now)).length,
    startedAt: fields.waitlistPriorityStartedAt, until: fields.waitlistPriorityUntil, now,
  });
  /** wpis tej osoby czeka na liście, a okno trwa → korzysta z puli okna */
  const listAccess = window.active && !!mine && !own && spotEntryOnList(mine, now);
  const d = window.active && !own && !listAccess
    ? capacityDecision(publicCapacityState(state, window), requested)
    : capacityDecision(state, requested, ownPeople);
  if (!d.ok) {
    throw new ConflictException({
      statusCode: 409,
      error: 'Conflict',
      message: eventFullMessage(opts.lng, d.available, d.requested),
      code: EVENT_FULL_CODE,
      available: d.available,
      requested: d.requested,
      waitlist: true,
      ...(listAccess ? { listPriority: true } : {}),
    });
  }
  return { entryId: own?.id ?? (listAccess && mine ? mine.id : null) };
}

// ── Okno pierwszeństwa listy: start po zwolnieniu miejsc ────────────────────────────────────────────────

export interface PrioritySnapshot { free: number; waiting: number }

/** Wolne miejsca i liczba czekających — stan „przed” operacją, która może zwolnić miejsca (pod blokadą eventu). */
export async function prioritySnapshot(tx: Db, inst: CapacityInstance, now = Date.now()): Promise<PrioritySnapshot> {
  const s = await instanceCapacityState(tx, inst, { now });
  return { free: s.free ?? 0, waiting: s.waiting };
}

/** Kogo powiadomić po zatwierdzeniu transakcji (same identyfikatory wpisów) i parametry okna. */
export interface PriorityNotice {
  instanceId: string;
  entryIds: string[];
  until: Date;
  startedAt: Date;
  kind: 'open' | 'keep';
}

/**
 * Po operacji, która mogła zwolnić miejsca — W TEJ SAMEJ transakcji, pod blokadą eventu (`lockInstanceStock`
 * wzięte wcześniej przez wołającego). Porównuje stan „przed” (`before`) ze stanem po operacji i wg `priorityOnRelease`:
 *  - otwiera nowe okno (zapis `waitlistPriorityStartedAt` / `waitlistPriorityUntil` na instancji) albo zostawia trwające,
 *  - oznacza wpisy, które mają dostać mail (`priorityNotifiedAt`) — dzięki temu nikt nie dostanie go dwa razy
 *    w tym samym oknie, także przy dwóch zwolnieniach jedno po drugim.
 * Zwraca listę do wysyłki PO zatwierdzeniu (`SpotWaitlistService.sendPriorityNotice`) albo null.
 * Limit miękki / opcja wyłączona / nic się nie zwolniło → null i żadnego zapisu.
 */
export async function openPriorityAfterRelease(
  tx: Db,
  inst: CapacityInstance,
  before: PrioritySnapshot,
  opts: { force?: boolean; now?: number } = {},
): Promise<PriorityNotice | null> {
  if (!hasHardCapacity(inst)) return null;
  const now = opts.now ?? Date.now();
  const [taken, entries, fields] = await Promise.all([takenSpots(tx, inst.id), openSpotEntries(tx, inst.id), priorityFields(tx, inst.id)]);
  // Zapisy zamknięte: mail „zarejestruj się” nie miałby sensu (formularz i tak odmówi) — okna nie otwieramy.
  if (fields.status !== 'OPEN') return null;
  const state = capacityState({ capacity: inst.capacity, hardCapacity: true, taken, reserved: reservedSpots(entries, now) });
  const after = { free: state.free ?? 0, waiting: entries.filter((e) => spotEntryOnList(e, now)).length };
  const action: PriorityRelease = priorityOnRelease({
    hard: true, enabled: fields.waitlistPriority, hours: fields.waitlistPriorityHours, before, after,
    startedAt: fields.waitlistPriorityStartedAt, until: fields.waitlistPriorityUntil, now, force: opts.force,
  });
  if (action.kind === 'none') return null;
  if (action.kind === 'open') {
    await tx.eventInstance.update({ where: { id: inst.id }, data: { waitlistPriorityStartedAt: action.startedAt, waitlistPriorityUntil: action.until } });
  }
  const ids = priorityRecipients(entries, action.startedAt, now).map((e) => e.id);
  if (ids.length) {
    await tx.spotWaitlistEntry.updateMany({ where: { id: { in: ids } }, data: { priorityNotifiedAt: new Date(now) } });
  }
  if (!ids.length && action.kind === 'keep') return null;
  return { instanceId: inst.id, entryIds: ids, until: action.until, startedAt: action.startedAt, kind: action.kind };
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


/** Pola instancji, po których widać, czy po zwolnieniu miejsc ma zadziałać automat okna pierwszeństwa. */
export interface ReleaseInstance extends CapacityInstance {
  waitlistPriority?: boolean | null;
}

/** Automat okna dotyczy eventu: twardy limit ORAZ opcja „najpierw dla listy oczekujących” włączona (domyślnie tak). */
export function releaseHookOn(inst: ReleaseInstance | null | undefined): inst is ReleaseInstance {
  return !!inst && hasHardCapacity(inst) && inst.waitlistPriority !== false;
}

/**
 * Instancja zgłoszenia — tylko gdy dotyczy jej automat okna; inaczej null (limit miękki, brak limitu albo opcja
 * wyłączona → wołający idzie dotychczasową ścieżką, bez blokady i bez żadnej zmiany zachowania).
 */
export async function releaseInstanceOfRegistration(db: Db, registrationId: string): Promise<ReleaseInstance | null> {
  const row = (await db.registration.findUnique({
    where: { id: registrationId },
    select: { instanceId: true, instance: { select: { capacity: true, hardCapacity: true, waitlistPriority: true } } },
  })) as { instanceId: string; instance: { capacity: number | null; hardCapacity?: boolean | null; waitlistPriority?: boolean | null } | null } | null;
  if (!row || !row.instance) return null;
  const inst = { id: row.instanceId, ...row.instance };
  return releaseHookOn(inst) ? inst : null;
}

/**
 * Operacja ZWALNIAJĄCA miejsca przy twardym limicie: jedna transakcja — blokada eventu (ta sama co przy zapisie,
 * jako pierwsza operacja) → stan „przed” → `fn` → ewentualne otwarcie okna pierwszeństwa i oznaczenie adresatów.
 * Zwraca wynik `fn` oraz listę do wysyłki PO zatwierdzeniu (`sendPriorityNotice`). Dzięki blokadzie publiczny zapis
 * nie „wciśnie się” między zwolnienie miejsca a otwarcie okna.
 */
export async function withSpotRelease<T>(
  prisma: Db,
  inst: ReleaseInstance,
  fn: (tx: Db) => Promise<T>,
  opts: { timeout?: number } = {},
): Promise<{ result: T; notice: PriorityNotice | null }> {
  return (await prisma.$transaction(async (txc: unknown) => {
    const tx = txc as Db;
    await lockInstanceStock(tx, inst.id);
    const before = await prioritySnapshot(tx, inst);
    const result = await fn(tx);
    const notice = await openPriorityAfterRelease(tx, inst, before);
    return { result, notice };
  }, { maxWait: 10_000, timeout: opts.timeout ?? 15_000 })) as { result: T; notice: PriorityNotice | null };
}
