import { Injectable, NotFoundException, ForbiddenException, BadRequestException, ConflictException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CourseAccessService } from '../courses/course-access.service';
import { PricingService } from '../pricing/pricing.service';
import { NotificationsService } from '../notifications/notifications.service';
import { buildIcs, googleCalendarUrl } from '../shared';
import { coded } from '../common/coded-error';
import { CreateRegistrationDto } from './dto/create-registration.dto';
import { v4 as uuid } from 'uuid';
import { guestInviteConfig, guestInvitePageLink, publicAppUrl } from '../invitations/guest-invite-config';
import { pricingFor, registrationCurrency, availableCurrencies, normalizeCurrency, baseCurrency, transferDetailsFor, eventAddons, touchesRoomStock, cleanAddonSelection, validateAddonSelection, addonProblemMessage, addonLines, nextAddonTimes, buildPriceInput, normalizeCountryCode, hasAccommodation, roomLabel, leaderDepositSplit, cleanDonation, buildSchedule, hasPaymentPlan, minDepositPctFor, normalizePaymentPlan, warsawDate, pricingAt, contactCountry, onlineProviderFor, onlineProvidersFor, PricingConfig, PriceAdjustment } from '../shared';
import { configuredOnlineProviders } from '../payments/tpay-config';
// Czysty helper (bez importu PaymentsModule): wygaszanie otwartych prób płatności online.
import { expireOpenOnlineAttempts } from '../payments/online-attempts';
import { netPaidByPayment } from '../payments/refund-ledger';
import type { MailAccommodation } from '../notifications/notifications.service';
import { assertRoomStock, instanceRoomAvailability } from './room-stock';
import { assertAddonStock, lockInstanceStock } from './addon-stock';
import { LeadsService } from './leads.service';
import { assertCapacity, closeSpotEntriesAfterRegistration, hasHardCapacity, instanceCapacityState, openPriorityAfterRelease, prioritySnapshot, releaseHookOn, type PriorityNotice } from '../spots/capacity-guard';
import { sendPriorityNoticeLater } from '../spots/priority-notice';
import { EVENT_FULL_CODE, overLimitBy } from '../shared';
import { applyDeclarationChoice, cleanDeclarationChoice, declarationOpenForGuest, declaredLines, publicDeclarations, matchParticipants, orderAfterSave, remapRoomIndexes } from '../shared';
import { declarationsField, guestDeclarationsView, readDeclarationsConfig } from '../declarations/declarations.store';

type RoomsInput = Array<{ roomId: string; participantIndexes: number[] }>;

/** Ręczna korekta ceny od admina — tylko znane pola, liczby nieujemne; null = brak korekty. */
function cleanAdjustment(raw: unknown): PriceAdjustment | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const a = raw as Record<string, unknown>;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const out: PriceAdjustment = {};
  const pct = num(a.discountPct);
  if (pct) out.discountPct = Math.min(100, pct);
  const amt = num(a.discountAmount);
  if (amt) out.discountAmount = amt;
  const ov = num(a.overrideTotal);
  if (ov !== undefined && a.overrideTotal !== null) out.overrideTotal = ov;
  if (typeof a.note === 'string' && a.note.trim()) out.note = a.note.trim().slice(0, 500);
  return Object.keys(out).length ? out : undefined;
}

/** Zapisany wybór dodatków (id → liczba sztuk) — także dodatki usunięte później z konfiguracji eventu. */
function storedAddons(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) {
    const q = v === true ? 1 : Math.floor(Number(v));
    if (Number.isFinite(q) && q > 0) out[id] = q;
  }
  return out;
}
function storedAddonTimes(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [id, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === 'string' && v) out[id] = v;
  return out;
}

/** Opcje z zapisanego zgłoszenia (transport, pościel, darowizna, dodatki z limitem, ręczna korekta). */
function storedOptions(optionsJson: unknown): { transport: boolean; bedding: boolean; donation?: number; addons?: Record<string, number>; addonsAt?: Record<string, string>; adjustment?: PriceAdjustment } {
  const o = (optionsJson ?? {}) as { transport?: boolean; bedding?: boolean; donation?: unknown; adjustment?: unknown; addons?: unknown; addonsAt?: unknown };
  const adjustment = cleanAdjustment(o.adjustment);
  const donation = cleanDonation(o.donation);
  const addons = storedAddons(o.addons);
  const hasAddons = Object.keys(addons).length > 0;
  return {
    transport: !!o.transport,
    bedding: !!o.bedding,
    ...(donation > 0 ? { donation } : {}),
    ...(hasAddons ? { addons, addonsAt: storedAddonTimes(o.addonsAt) } : {}),
    ...(adjustment ? { adjustment } : {}),
  };
}

/** Czy zgłoszenie w tym statusie zajmuje sztuki dodatków (anulowane i lista rezerwowa — nie). */
const addonHolding = (status: string) => status !== 'CANCELLED' && status !== 'WAITLIST';

/** Link do strony zgłoszenia gościa (zmiana / domówienie noclegu). */
export function manageRegistrationLink(editToken: string): string {
  return `${publicAppUrl()}/z/${editToken}`;
}

/**
 * Czyści skład pokoi: tylko znane typy pokoi, indeksy w zakresie, każda osoba w jednym
 * pokoju, bez pustych pokoi. Zwraca też, ile osób zostało bez noclegu.
 */
function normalizeRooms(rooms: RoomsInput | undefined, n: number, cfg: PricingConfig | null): RoomsInput {
  const known = new Set((cfg?.rooms ?? []).map((r) => r.id));
  const used = new Set<number>();
  const out: RoomsInput = [];
  for (const r of rooms ?? []) {
    if (!r || typeof r.roomId !== 'string') continue;
    if (known.size > 0 && !known.has(r.roomId)) throw new BadRequestException(`Nieznany typ pokoju: ${r.roomId}`);
    const idx: number[] = [];
    for (const i of Array.isArray(r.participantIndexes) ? r.participantIndexes : []) {
      if (!Number.isInteger(i) || i < 0 || i >= n || used.has(i)) continue;
      used.add(i);
      idx.push(i);
    }
    if (idx.length) out.push({ roomId: r.roomId, participantIndexes: idx });
  }
  return out;
}

/**
 * Kontakt przed zapisem: `countryCode` zawsze jako 2 wielkie litery. Puste / niepoprawne → klucz znika
 * (przy scalaniu z istniejącym kontaktem `clear` usuwa też zapisany kraj — wtedy decyduje język).
 * Pola nieobecnego w wejściu nie ruszamy.
 */
export function cleanContactCountry<T extends Record<string, unknown>>(incoming: T): { contact: T; clear: boolean } {
  if (!incoming || typeof incoming !== 'object' || !('countryCode' in incoming)) return { contact: incoming, clear: false };
  const { countryCode, ...rest } = incoming as Record<string, unknown>;
  const cc = normalizeCountryCode(countryCode);
  return cc ? { contact: { ...rest, countryCode: cc } as unknown as T, clear: false } : { contact: rest as unknown as T, clear: true };
}

/** Scala kontakt zgłoszenia z poprawką (admin / gość), pilnując formatu `countryCode`. */
function mergeContact(existing: unknown, incoming: Record<string, unknown>): object {
  const { contact, clear } = cleanContactCountry(incoming);
  const base = { ...((existing ?? {}) as Record<string, unknown>) };
  if (clear) delete base.countryCode;
  return { ...base, ...contact };
}

/** Walidacja noclegu wg ustawień eventu (nocleg obowiązkowy → każdy w pokoju; pojemność). */
function assertRooms(rooms: RoomsInput, n: number, cfg: PricingConfig | null) {
  if (!cfg || !hasAccommodation(cfg)) return;
  for (const r of rooms) {
    const def = cfg.rooms.find((x) => x.id === r.roomId);
    if (def && r.participantIndexes.length > def.cap) {
      throw coded(new BadRequestException(`Pokój „${roomLabel(def.name)}" mieści maks. ${def.cap} os.`), 'ROOM_OVER_CAPACITY', { name: roomLabel(def.name), cap: def.cap });
    }
  }
  if (!cfg.accommodationOptional) {
    const assigned = rooms.reduce((s, r) => s + r.participantIndexes.length, 0);
    if (assigned < n) throw coded(new BadRequestException('Każdy uczestnik musi mieć przypisany pokój.'), 'ROOM_REQUIRED');
  }
}

/** Podsumowanie noclegu do maili. */
/** Język maili: PL, EN, IT, KO, ZH — inne języki gościa dostają angielski. */
export const mailLang = (locale: string | null | undefined): 'pl' | 'en' | 'it' | 'ko' | 'zh' =>
  !locale || locale === 'pl' ? 'pl' : locale === 'it' || locale === 'ko' || locale === 'zh' ? locale : 'en';

/** Tytuł eventu w języku `lng`; brak → EN (dla gości spoza PL), potem PL. */
export function titleFor(title: unknown, lng: string | null | undefined): string {
  if (typeof title === 'string') return title;
  const m = (title ?? {}) as Record<string, string>;
  const l = (lng || 'pl').slice(0, 2);
  const order = l === 'pl' ? ['pl', 'en'] : [l, 'en', 'pl'];
  for (const k of order) if (m[k]?.trim()) return m[k];
  return Object.values(m).find((v) => typeof v === 'string' && v.trim()) ?? '';
}

export function mailAccommodation(cfg: PricingConfig | null, rooms: RoomsInput, n: number, lng: string): MailAccommodation {
  const assigned = rooms.reduce((s, r) => s + r.participantIndexes.length, 0);
  return {
    offered: hasAccommodation(cfg),
    nights: cfg?.nights ?? 0,
    rooms: rooms.map((r) => ({
      name: roomLabel(cfg?.rooms.find((x) => x.id === r.roomId)?.name ?? r.roomId, lng),
      people: r.participantIndexes.length,
    })),
    withoutRoom: Math.max(0, n - assigned),
  };
}
import {
  mapRegStatus,
  mapPaymentStatus,
  mapPaymentMethod,
  mapGender,
  mapParticipantType,
  contractStatusFilter,
  num,
  iso,
} from '../admin/personal-os.mapper';

@Injectable()
export class RegistrationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
    private readonly notifications: NotificationsService,
    private readonly courseAccess: CourseAccessService,
    private readonly leads: LeadsService,
  ) {}

  async create(dto: CreateRegistrationDto) {
    const instance = await this.prisma.eventInstance.findUnique({
      where: { id: dto.instanceId },
      include: { series: { include: { page: true } } },
    });
    if (!instance) throw new NotFoundException('Event instance not found');
    if (instance.status !== 'OPEN') {
      throw coded(new ForbiddenException('Zapisy na to wydarzenie są już zamknięte.'), 'REGISTRATION_CLOSED');
    }
    // Strona eventu może być widoczna wcześniej (licznik do startu) — zapisy dopiero od `registrationOpensAt`.
    if (instance.registrationOpensAt && instance.registrationOpensAt.getTime() > Date.now()) {
      throw coded(new ForbiddenException('Zapisy na to wydarzenie jeszcze się nie rozpoczęły.'), 'REGISTRATION_NOT_OPEN');
    }

    // Event „na zaproszenie": udział potwierdza się wyłącznie zaproszeniem (link /i/:token
    // albo dopasowanie danych do listy gości). Zwykła rejestracja jest zabroniona także
    // na poziomie API — samo ukrycie formularza w UI to nie jest zabezpieczenie.
    const seriesType = (instance.series as { type?: string })?.type;
    if (seriesType === 'INVITE') {
      throw coded(new ForbiddenException(
        'To jest wydarzenie tylko dla zaproszonych gości — rejestracja odbywa się przez osobisty link z zaproszenia.',
      ), 'INVITE_ONLY');
    }

    // Pokoje (nocleg) — przy noclegu opcjonalnym osoby bez pokoju płacą formację + wyżywienie.
    const rawCfg = (instance.pricingConfig ?? null) as unknown as PricingConfig | null;
    // Waluta zgłoszenia: wyznacza ją SERWER z kraju zamieszkania zgłaszającego (potem z języka) i tylko
    // spośród walut, w których event ma komplet cennika. Od tej chwili całe zgłoszenie liczy się z cennika
    // tej waluty (`cfg`): cena, poziom cen, dodatki, zadatek, harmonogram, maile.
    const currency = registrationCurrency(rawCfg, dto.contact, dto.locale);
    const cfg = pricingFor(rawCfg, currency);

    // Zaliczka u lidera: tylko gdy event ją włączył i gość wybrał wspólnotę z listy (nie „Inna").
    if (dto.paymentMethod === 'LEADER_DEPOSIT') {
      const allowed = ((instance as { paymentMethods?: string[] }).paymentMethods ?? []).includes('LEADER_DEPOSIT');
      const c = dto.contact as unknown as { community?: string; communityOther?: boolean };
      if (!allowed) throw coded(new BadRequestException('Zaliczka u lidera nie jest dostępna dla tego wydarzenia.'), 'LEADER_DEPOSIT_UNAVAILABLE');
      if (!c.community?.trim() || c.communityOther) {
        throw coded(new BadRequestException('Zaliczka u lidera jest dostępna tylko dla członków wspólnot z listy ICPE.'), 'LEADER_DEPOSIT_MEMBERS_ONLY');
      }
    }
    const n = dto.participants.length;
    // TWARDY LIMIT MIEJSC (`EventInstance.hardCapacity`; wyłączony = nic się nie zmienia): zgłoszenie musi zmieścić się
    // w całości — inaczej 409 `EVENT_FULL` z liczbą wolnych miejsc (front proponuje listę oczekujących).
    // Tu sprawdzenie WSTĘPNE (bez blokady); wiążące jest niżej, w transakcji z blokadą eventu.
    const hardCap = hasHardCapacity(instance as { capacity?: number | null; hardCapacity?: boolean | null });
    if (hardCap) await assertCapacity(this.prisma, instance, n, { lng: dto.locale, waitlistToken: dto.waitlistToken });
    const rooms = normalizeRooms(dto.rooms, n, cfg);
    assertRooms(rooms, n, cfg);
    // Limit pokoi: nie przyjmujemy zgłoszenia na wyczerpany typ pokoju (409 z nazwą pokoju w języku gościa).
    // To jest sprawdzenie WSTĘPNE (bez blokady) — żeby nie liczyć ceny dla zgłoszenia, które i tak odpadnie.
    // Wiążące sprawdzenie jest niżej, w transakcji z blokadą eventu.
    await assertRoomStock(this.prisma, dto.instanceId, cfg, rooms, undefined, dto.locale);
    const limitedRooms = touchesRoomStock(cfg, rooms);
    // Darowizna na dofinansowanie pobytu innych — tylko gdy event ją włączył.
    const donation = cfg?.donationEnabled ? cleanDonation(dto.options?.donation) : 0;
    // Dodatki z limitem (np. dostawka) — tylko gdy event je skonfigurował; inaczej nic się nie zmienia.
    const addonDefs = eventAddons(cfg);
    const addonPeople = dto.participants.map((p) => ({ type: p.type, age: p.age ?? 0 }));
    const addons = addonDefs.length ? cleanAddonSelection((dto.options as { addons?: unknown } | undefined)?.addons, addonDefs) : {};
    const hasAddons = Object.keys(addons).length > 0;
    if (hasAddons) {
      // Reguły niezależne od zajętości (maks. na zgłoszenie, warunek wieku) — od razu 400.
      const bad = validateAddonSelection(addonDefs, addons, addonPeople, {});
      if (bad.length) throw new BadRequestException(addonProblemMessage(bad[0], addonDefs, dto.locale));
      // Wstępne sprawdzenie limitu (bez blokady) — żeby nie liczyć ceny dla zgłoszenia, które i tak odpadnie.
      // Wiążące sprawdzenie jest niżej, w transakcji z blokadą.
      await assertAddonStock(this.prisma, dto.instanceId, addonDefs, addons, addonPeople, dto.locale);
    }
    // Gość nie może sam ustawić korekty ceny — tylko transport/pościel/darowiznę/dodatki.
    const guestOptions = {
      transport: !!dto.options?.transport,
      bedding: !!dto.options?.bedding,
      ...(donation > 0 ? { donation } : {}),
      ...(hasAddons ? { addons, addonsAt: nextAddonTimes(addons, null, new Date().toISOString()) } : {}),
    };
    const priceInput = buildPriceInput(
      dto.participants.map((p) => ({ type: p.type, age: p.age ?? 0 })),
      rooms,
      guestOptions,
      dto.discountCode,
    );

    // Cena wiążąca — obliczona server-side na podstawie config eventu (lub DEFAULT_PRICING)
    const priceResult = await this.pricing.quote(priceInput, dto.instanceId, undefined, currency);

    const editToken = uuid();

    // „Deklaracje udziału” (np. ewangelizacja po rekolekcjach) — per uczestnik, tylko deklaracje włączone w evencie
    // i przed terminem zmian. Nie wchodzą do wyceny, limitów ani pokoi. Event bez deklaracji: nic się nie zmienia
    // (uczestnik zapisuje się bez pola `declarations`).
    const declDefs = publicDeclarations(await readDeclarationsConfig(this.prisma, dto.instanceId));
    const declOpen = declDefs.filter((d) => declarationOpenForGuest(d));
    const declNow = new Date().toISOString();
    const declFor = (p: { declarations?: unknown }) =>
      declOpen.length ? applyDeclarationChoice(null, cleanDeclarationChoice(p.declarations, declOpen), 'guest', declNow).next : null;

    const createArgs = {
      data: {
        instanceId: dto.instanceId,
        locale: dto.locale,
        // countryCode: 2 wielkie litery albo brak (DTO już to sprawdził; tu tylko porządek zapisu).
        contact: cleanContactCountry(dto.contact as unknown as Record<string, unknown>).contact as object,
        // roomsJson — skład pokoi (nowy model kompozycji); pole dodane do schematu Prisma
        ...(({ roomsJson: rooms as unknown }) as { roomsJson: unknown }),
        optionsJson: guestOptions as unknown,
        discountCode: dto.discountCode,
        dietaryNotes: dto.dietaryNotes,
        totalPrice: priceResult.total,
        currency: priceResult.currency,
        paymentMethod: dto.paymentMethod,
        editToken,
        status: dto.paymentMethod === 'ONLINE' ? 'PENDING_PAYMENT' : 'AWAITING_TRANSFER',
        participants: {
          create: dto.participants.map(p => ({
            type: p.type === 'adult' ? 'ADULT' : 'CHILD' as 'ADULT' | 'CHILD',
            firstName: p.firstName,
            lastName: p.lastName ?? '',
            age: p.age,
            gender: (p.gender === 'F' ? 'FEMALE' : p.gender === 'M' ? 'MALE' : 'OTHER') as 'MALE' | 'FEMALE' | 'OTHER',
            dietary: p.dietary,
            ...(declFor(p) ? { declarations: declFor(p) } : {}),
          })),
        },
      } as any,
      include: { participants: true as const },
    };
    // Jedna funkcja zapisu dla obu ścieżek — typ wyniku (z `participants`) wynika z `include`.
    const createRegistration = (client: PrismaService) =>
      client.registration.create(createArgs);
    // Bez pokoju z limitem i bez dodatków: zapis dokładnie jak dotąd (najkrótsza ścieżka, bez blokady).
    // Z pokojem z limitem (`stock`) albo z dodatkiem: blokada eventu + ponowne przeliczenie zajętości
    // i zapis w JEDNEJ transakcji — dwa równoczesne zgłoszenia nie wezmą tego samego ostatniego pokoju
    // ani tej samej sztuki dodatku. Gdy limit wyczerpał się w międzyczasie → 409 z nazwą pokoju /
    // dodatku w języku gościa; nic nie zostaje zapisane.
    // Twardy limit miejsc: ZAWSZE ta ścieżka — JEDNA blokada eventu (ta sama co dla pokoi i dodatków), brana jako
    // pierwsza operacja transakcji; kolejność sprawdzeń pod blokadą: miejsca → pokoje → dodatki → zapis. Dwóch gości
    // na ostatnie miejsce: drugi czeka na blokadę, liczy zajętość już z pierwszym i dostaje 409 `EVENT_FULL`.
    const registration = hasAddons || limitedRooms || hardCap
      ? await this.prisma.$transaction(async (txc: unknown) => {
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          const tx = txc as any;
          await lockInstanceStock(tx, dto.instanceId);
          const spot = hardCap ? await assertCapacity(tx, instance, n, { lng: dto.locale, waitlistToken: dto.waitlistToken }) : null;
          if (limitedRooms) await assertRoomStock(tx, dto.instanceId, cfg, rooms, undefined, dto.locale);
          if (hasAddons) await assertAddonStock(tx, dto.instanceId, addonDefs, addons, addonPeople, dto.locale);
          const created = await createRegistration(tx);
          // Rejestracja z zaproszenia z listy oczekujących (albo osoby, która na niej czekała): wpis → „zarejestrowany”,
          // rezerwacja znika w tej samej transakcji (miejsca zajęło prawdziwe zgłoszenie).
          if (spot) await closeSpotEntriesAfterRegistration(tx, dto.instanceId, created.id, { entryId: spot.entryId, email: (dto.contact as { email?: string }).email });
          return created;
        }, { maxWait: 10_000, timeout: 15_000 })
      : await createRegistration(this.prisma);

    // Rejestracja z osobistego zaproszenia (gość dodany przez uczestnika lub admina na zwykłym
    // evencie): spinamy zaproszenie ze zgłoszeniem, żeby lista gości pokazała „zarejestrowany".
    // Nieważny token nie blokuje zapisu — zgłoszenie jest ważne samo w sobie.
    let isParticipantGuest = false;
    if (dto.invitationToken) {
      try {
        const inv = await this.prisma.invitation.findUnique({ where: { token: dto.invitationToken } });
        const rec = inv as unknown as {
          id: string; instanceId: string; registrationId: string | null; confirmedAt: Date | null;
          invitedByInvitationId?: string | null; invitedByRegistrationId?: string | null;
        } | null;
        if (rec && rec.instanceId === dto.instanceId && !rec.registrationId) {
          await this.prisma.invitation.update({
            where: { id: rec.id },
            data: { registrationId: registration.id, confirmedAt: rec.confirmedAt ?? new Date() } as never,
          });
        }
        isParticipantGuest = !!(rec && (rec.invitedByInvitationId || rec.invitedByRegistrationId));
      } catch (e) {
        console.error('Linking invitation to registration failed:', (e as Error).message);
      }
    }

    // Link „Zaproś gościa" w mailu — gdy event ma włączoną tę ścieżkę, a zapisany sam nie jest
    // gościem innego uczestnika (bez łańcucha zaproszeń).
    const gi = guestInviteConfig(instance.series?.page?.customFields);
    const guestInviteLink = gi.enabled && !isParticipantGuest ? guestInvitePageLink(editToken) : undefined;

    // Send confirmation mail (fire-and-forget)
    const title = titleFor(instance.title, mailLang(dto.locale)) || 'Event';
    this.notifications.sendConfirmation({
      to: (dto.contact as { email: string }).email,
      locale: dto.locale,
      registrationId: registration.id,
      eventTitle: title,
      startsAt: instance.startsAt,
      totalPrice: priceResult.total,
      currency: priceResult.currency,
      paymentMethod: dto.paymentMethod,
      editToken,
      guestInviteLink,
      leaderDepositPct: cfg?.leaderDepositPct,
      donation: priceResult.donation ?? 0,
      addons: hasAddons ? addonLines(addonDefs, addons, mailLang(dto.locale)).map((a) => ({ name: a.name, qty: a.qty })) : undefined,
      // Deklaracje udziału: kto zadeklarował (jedna linia per deklaracja) + link do strony zgłoszenia, gdzie można to zmienić.
      ...(declDefs.length
        ? {
            declarations: declaredLines(declDefs, registration.participants as Array<{ firstName: string; lastName: string; declarations?: unknown }>, mailLang(dto.locale))
              .map((l) => ({ label: l.label, names: l.names })),
            declarationsLink: manageRegistrationLink(editToken),
          }
        : {}),
      // Harmonogram wpłat (zadatek + raty z terminami), gdy event go ma.
      schedule: (() => {
        const plan = normalizePaymentPlan(cfg?.paymentPlan);
        if (!hasPaymentPlan(plan)) return undefined;
        return buildSchedule(priceResult.total, plan, warsawDate(), minDepositPctFor(cfg?.rooms, rooms.map((r) => r.roomId)))
          .map((it) => ({ label: it.label, dueDate: it.dueDate, amount: it.amount, atRegistration: it.atRegistration }));
      })(),
      accommodation: mailAccommodation(cfg, rooms, n, mailLang(dto.locale)),
      manageLink: hasAccommodation(cfg) ? manageRegistrationLink(editToken) : undefined,
      // Strona zgłoszenia (stan, harmonogram, wpłaty) — w każdym potwierdzeniu płatnego eventu.
      statusLink: priceResult.total > 0 ? manageRegistrationLink(editToken) : undefined,
      // Płatność online: event ma ONLINE, PLN i reguła kraj / język daje Tpay (w trybie mock zawsze false).
      payOnline:
        priceResult.total > 0 &&
        ((instance as { paymentMethods?: string[] }).paymentMethods ?? []).includes('ONLINE') &&
        onlineProviderFor(contactCountry(dto.contact), dto.locale, configuredOnlineProviders(), priceResult.currency || 'PLN') !== null,
      // Którzy dostawcy (Tpay / Stripe) — treść zdania w mailu: „BLIK · szybki przelew” i / albo „kartą”.
      onlineProviders:
        priceResult.total > 0 && ((instance as { paymentMethods?: string[] }).paymentMethods ?? []).includes('ONLINE')
          ? onlineProvidersFor(contactCountry(dto.contact), dto.locale, configuredOnlineProviders(), priceResult.currency || 'PLN')
          : [],
    }).catch(console.error);

    // Formacja online: kurs z `grantOn = ANY_ACTIVE` daje dostęp już od zapisu.
    this.courseAccess.syncRegistrationSafe(registration.id);

    // Rozpoczęte zgłoszenie (lead) → dokończone: bez przypomnienia.
    // Zamykamy lead pod adresem zgłoszenia i wszystkie leady tej sesji formularza (`leadKey`).
    void this.leads.markConverted(dto.instanceId, (dto.contact as { email: string }).email, registration.id, dto.leadKey);

    return {
      registration: this.mapToDto(registration),
      summary: priceResult,
      // Front pokazuje przycisk „Zaproś gościa" na ekranie sukcesu tylko, gdy to true.
      canInviteGuests: !!guestInviteLink,
      payment:
        dto.paymentMethod === 'BANK_TRANSFER'
          ? { method: 'BANK_TRANSFER', transferTitle: `REG-${registration.id}` }
          : dto.paymentMethod === 'CASH'
            ? { method: 'CASH', note: 'Płatność gotówką na miejscu' }
            : dto.paymentMethod === 'LEADER_DEPOSIT'
              ? { method: 'LEADER_DEPOSIT', ...leaderDepositSplit(priceResult.total, cfg) }
            : { method: 'ONLINE', registrationId: registration.id },
    };
  }

  /**
   * Edycja zgłoszenia przez admina (Personal OS / panel). Przyjmuje pełny nowy skład
   * (kontakt, uczestnicy, pokoje, opcje) i PONOWNIE przelicza cenę. Podmienia uczestników,
   * aktualizuje roomsJson, totalPrice i ewentualną płatność PENDING. Nie zmienia statusu ani
   * metody płatności.
   */
  async adminUpdate(id: string, dto: {
    contact?: Record<string, unknown>;
    participants: Array<{
      /** id dotychczasowej osoby (panel je przysyła) — osoba jest aktualizowana w miejscu, nie tworzona od nowa */
      id?: string;
      type: 'adult' | 'child'; firstName: string; lastName?: string; age?: number; gender?: string; dietary?: string;
      /** deklaracje udziału: id → tak / nie. Brak pola = deklaracje tej osoby zostają bez zmian (np. Personal OS). */
      declarations?: Record<string, boolean>;
    }>;
    rooms: Array<{ roomId: string; participantIndexes: number[] }>;
    options?: {
      transport?: boolean; bedding?: boolean; donation?: number; adjustment?: unknown;
      /** dodatki z limitem: brak pola = zostają zapisane; obiekt = nowy wybór ({} = usuń wszystkie) */
      addons?: Record<string, number>;
      /** admin świadomie przekracza limit sztuk dodatku */
      addonsOverLimit?: boolean;
    };
    discountCode?: string;
    dietaryNotes?: string | null;
    locale?: string;
    /** Pokoje z puli zarezerwowanej dla gości specjalnych (nie zmniejszają puli publicznej). */
    roomsReserved?: boolean;
    /**
     * Twardy limit miejsc: admin świadomie zwiększa liczbę osób ponad limit. Bez tej flagi edycja, która
     * przekroczyłaby limit, kończy się 409 `EVENT_FULL` (z `overBy`) i niczego nie zapisuje.
     */
    overCapacity?: boolean;
    /**
     * Zmiana WALUTY zgłoszenia (tylko admin): cena jest liczona od nowa z cennika tej waluty.
     * Wymaga `confirmCurrencyChange: true`; odmowa, gdy zgłoszenie ma zaksięgowane wpłaty w starej walucie.
     * Brak pola = waluta bez zmian (klienci, którzy jej nie znają, np. Personal OS).
     */
    currency?: string;
    confirmCurrencyChange?: boolean;
  }) {
    const reg = await this.prisma.registration.findUnique({
      where: { id },
      include: { instance: { select: { pricingConfig: true, capacity: true, hardCapacity: true, waitlistPriority: true } }, participants: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
    });
    if (!reg) throw new NotFoundException('Registration not found');
    // Twardy limit miejsc: liczy się tylko ZWIĘKSZENIE liczby osób w zgłoszeniu, które trzyma miejsce.
    const capInst = { id: reg.instanceId, ...(((reg as { instance?: unknown }).instance ?? {}) as { capacity?: number | null; hardCapacity?: boolean | null; waitlistPriority?: boolean | null }) };
    const peopleBefore = Math.max(1, reg.participants.length);
    const peopleAfter = Math.max(1, dto.participants.length);
    const capacityGrows = hasHardCapacity(capInst) && addonHolding(reg.status) && peopleAfter > peopleBefore;
    // ZMNIEJSZENIE liczby osób zwalnia miejsca: przy włączonym automacie okna pierwszeństwa listy zapis idzie pod blokadą
    // eventu, żeby okno otworzyło się w tej samej transakcji (opcja wyłączona / limit miękki → dotychczasowa ścieżka).
    const capacityShrinks = releaseHookOn(capInst) && addonHolding(reg.status) && peopleAfter < peopleBefore;
    let priorityNotice: PriorityNotice | null = null;

    // Stabilne id uczestników (Karta Uczestnika, etap 0 — docs/24): nowa lista osób jest DOPASOWANA do dotychczasowej
    // (jawne id → pozycja + nazwisko → nazwisko → pozycja przy tej samej liczbie osób). Dopasowane osoby są niżej
    // aktualizowane w miejscu (id zostaje, a z nim wszystko, co jest do niego przypięte), nowe tworzone, usunięte kasowane.
    // „Deklaracje udziału” idą za dopasowaną osobą. Admin może je zmienić polem `declarations` przy osobie — wtedy wpis
    // dostaje źródło „admin”. Klient, który pola nie przysyła, niczego nie zmienia.
    const prevPeople = (reg.participants as unknown as Array<{ id: string; firstName: string; lastName: string; declarations?: unknown }>)
      .map((p) => ({ id: p.id, firstName: p.firstName, lastName: p.lastName, declarations: p.declarations }));
    const personMatch = matchParticipants(prevPeople, dto.participants.map((pp) => ({
      id: typeof pp.id === 'string' ? pp.id : null, firstName: pp.firstName, lastName: pp.lastName ?? '',
    })));
    const prevDecl = personMatch.map((j) => (j === null ? null : prevPeople[j].declarations ?? null));
    const keptIds = personMatch.filter((j): j is number => j !== null).map((j) => prevPeople[j].id);
    // Kolejność w bazie po zapisie (dopasowani w dotychczasowej kolejności, potem nowi) — pokoje wskazują osoby indeksami.
    const savedOrder = orderAfterSave(personMatch);
    const declSent = dto.participants.some((pp) => pp.declarations !== undefined && pp.declarations !== null);
    // Admin może zmieniać także deklaracje wyłączone (cała lista z konfiguracji), bez terminu.
    const declAll = declSent ? (await readDeclarationsConfig(this.prisma, reg.instanceId)).items : [];
    const declAdminNow = new Date().toISOString();
    const declNext = dto.participants.map((pp, i) =>
      applyDeclarationChoice(prevDecl[i], cleanDeclarationChoice(pp.declarations, declAll), 'admin', declAdminNow).next);

    // Opcje + ręczna korekta ceny (rabat % / kwotowy / kwota końcowa) — tylko z panelu admina.
    const adj = cleanAdjustment(dto.options?.adjustment);
    // Darowizna gościa zostaje przy zgłoszeniu, chyba że admin poda nową kwotę (0 = usuń).
    const donation = dto.options?.donation === undefined
      ? storedOptions((reg as { optionsJson?: unknown }).optionsJson).donation ?? 0
      : cleanDonation(dto.options.donation);
    // Admin może zostawić osoby bez pokoju (np. ktoś zrezygnował z noclegu) — bez blokady.
    const rawCfg = ((reg as { instance?: { pricingConfig?: unknown } }).instance?.pricingConfig ?? null) as PricingConfig | null;
    // Waluta zgłoszenia: zapisana przy rejestracji; zmienia ją wyłącznie admin, świadomie.
    const oldCurrency = normalizeCurrency(reg.currency) ?? baseCurrency(rawCfg);
    const wanted = dto.currency === undefined || dto.currency === null || dto.currency === '' ? oldCurrency : normalizeCurrency(dto.currency);
    if (!wanted) throw new BadRequestException('Nieznana waluta. Dozwolone: PLN, EUR, USD.');
    if (wanted !== oldCurrency) {
      if (dto.confirmCurrencyChange !== true) {
        throw new BadRequestException(`Zmiana waluty zgłoszenia z ${oldCurrency} na ${wanted} wymaga wyraźnego potwierdzenia.`);
      }
      if (!availableCurrencies(rawCfg).includes(wanted)) {
        throw new BadRequestException(`To wydarzenie nie ma kompletnego cennika w walucie ${wanted} — najpierw uzupełnij go w „Edytuj event” ▸ Cennik.`);
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const booked = await (this.prisma as any).payment.count({ where: { registrationId: id, status: { in: ['PAID', 'REFUNDED'] } } });
      if (booked > 0) {
        throw new ConflictException(
          `Nie można zmienić waluty: to zgłoszenie ma już zaksięgowane wpłaty w ${oldCurrency}. ` +
          `Zwróć albo cofnij te wpłaty w zakładce „Płatności” i spróbuj ponownie, albo anuluj to zgłoszenie i utwórz nowe w walucie ${wanted}.`,
        );
      }
      // PUNKT ZACZEPIENIA „wygaś próby online”: otwarte strony płatności (Stripe) są w STAREJ walucie i nie da się
      // ich zmienić — wygaszamy je PRZED zapisem nowej waluty. Błąd wygaszenia nie blokuje zmiany (ostrzeżenie w logu;
      // gdyby wpłata mimo to przyszła, zostanie zaksięgowana poza sumą, z alertem do organizatora).
      try {
        const exp = await expireOpenOnlineAttempts(this.prisma, id);
        for (const w of exp.warnings) console.warn(`[zmiana waluty ${id}] ${w}`);
      } catch (e) {
        console.warn(`[zmiana waluty ${id}] wygaszanie prób online nieudane: ${(e as Error).message}`);
      }
    }
    const regCurrency = wanted;
    const cfg = pricingFor(rawCfg, regCurrency);
    // Dodatki z limitem: klient, który ich nie zna (np. Personal OS), nie wysyła pola → zostają bez zmian.
    const addonDefs = eventAddons(cfg);
    const prevOpts = storedOptions((reg as { optionsJson?: unknown }).optionsJson);
    const prevAddons = prevOpts.addons ?? {};
    const addonsSent = dto.options?.addons !== undefined && dto.options.addons !== null;
    const addons = addonsSent ? cleanAddonSelection(dto.options!.addons, addonDefs) : prevAddons;
    const hasAddons = Object.keys(addons).length > 0;
    // Limit sprawdzamy tylko, gdy admin zamawia WIĘCEJ niż było (zmiana innych pól zgłoszenia ponad limitem nie blokuje).
    const addonsIncreased = addonsSent && Object.entries(addons).some(([k, q]) => q > (prevAddons[k] ?? 0));
    const adminOptions = {
      transport: !!dto.options?.transport,
      bedding: !!dto.options?.bedding,
      ...(donation > 0 ? { donation } : {}),
      ...(hasAddons ? { addons, addonsAt: nextAddonTimes(addons, prevOpts.addonsAt, new Date().toISOString()) } : {}),
      ...(adj ? { adjustment: adj } : {}),
    };
    const rooms = normalizeRooms(dto.rooms, dto.participants.length, cfg);
    const priceInput = buildPriceInput(
      dto.participants.map((pp) => ({ type: pp.type, age: pp.age ?? 0 })),
      rooms,
      adminOptions,
      dto.discountCode,
    );
    // Poziom cen z dnia zapisu — edycja zgłoszenia nie przenosi go na droższy próg.
    const priceResult = await this.pricing.quote(priceInput, reg.instanceId, reg.createdAt, regCurrency);

    const personData = (pp: (typeof dto.participants)[number], i: number) => ({
      type: (pp.type === 'adult' ? 'ADULT' : 'CHILD') as 'ADULT' | 'CHILD',
      firstName: pp.firstName,
      lastName: pp.lastName ?? '',
      // null (a nie undefined) — przy aktualizacji w miejscu undefined zostawiłby starą wartość
      age: pp.age ?? null,
      gender: (pp.gender === 'F' ? 'FEMALE' : pp.gender === 'M' ? 'MALE' : 'OTHER') as 'MALE' | 'FEMALE' | 'OTHER',
      dietary: pp.dietary ?? null,
      ...(declNext[i] ? { declarations: declNext[i] as object } : {}),
    });
    // Nowe osoby dostają rosnące `createdAt` (później niż dotychczasowe) — kolejność w bazie = `savedOrder`.
    const createdBase = Date.now();
    const freshIdx = personMatch.map((j, i) => (j === null ? i : -1)).filter((i) => i >= 0);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const ops = (p: any) => [
      // Fizyczne przydziały pokoi (RoomAssignment, praktycznie nieużywane) jak dotąd czyścimy przy edycji.
      p.roomAssignment.deleteMany({ where: { registrationId: id } }),
      // Usunięte osoby; dopasowane zostają (aktualizacja w miejscu niżej).
      p.participant.deleteMany({ where: { registrationId: id, id: { notIn: keptIds } } }),
      ...personMatch.flatMap((j, i) => (j === null ? [] : [
        p.participant.update({ where: { id: prevPeople[j].id }, data: personData(dto.participants[i], i) }),
      ])),
      ...freshIdx.map((i, k) => p.participant.create({
        data: { registrationId: id, createdAt: new Date(createdBase + k), ...personData(dto.participants[i], i) },
      })),
      p.payment.updateMany({
        where: { registrationId: id, status: 'PENDING' },
        data: { amount: priceResult.total, currency: priceResult.currency },
      }),
      p.registration.update({
        where: { id },
        data: {
          // Scalamy z istniejącym kontaktem — formularz admina edytuje tylko część pól
          // (adres, parafia, wspólnota zostają).
          ...(dto.contact ? { contact: mergeContact(reg.contact, dto.contact) } : {}),
          ...(dto.locale ? { locale: dto.locale } : {}),
          roomsJson: remapRoomIndexes(rooms, savedOrder) as unknown,
          ...(typeof dto.roomsReserved === 'boolean' ? { roomsReserved: dto.roomsReserved } : {}),
          optionsJson: adminOptions as unknown,
          discountCode: dto.discountCode ?? null,
          dietaryNotes: dto.dietaryNotes ?? null,
          totalPrice: priceResult.total,
          currency: priceResult.currency,
        },
      }),
    ];
    const addonsLocked = addonsIncreased && addonHolding(reg.status);
    if (addonsLocked || capacityGrows || capacityShrinks) {
      // Admin dokłada dodatek albo osoby przy twardym limicie miejsc: blokada eventu + przeliczenie zajętości + zapis
      // w jednej transakcji. Ponad limit tylko po wyraźnym potwierdzeniu (`addonsOverLimit: true` / `overCapacity: true`).
      priorityNotice = await this.prisma.$transaction(async (txc: unknown) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const tx = txc as any;
        await lockInstanceStock(tx, reg.instanceId);
        const spotsBefore = capacityShrinks ? await prioritySnapshot(tx, capInst) : null;
        if (capacityGrows) {
          const state = await instanceCapacityState(tx, capInst, { excludeRegistrationId: id });
          const overBy = overLimitBy(state, peopleAfter);
          if (overBy > 0 && dto.overCapacity !== true) {
            throw new ConflictException({
              statusCode: 409, error: 'Conflict', code: EVENT_FULL_CODE, overBy, available: state.free ?? 0, requested: peopleAfter,
              message: `Twardy limit miejsc: po tej zmianie zgłoszenie będzie miało ${peopleAfter} os., a wolnych miejsc (z jego dotychczasowymi) jest ${state.free ?? 0} — to przekroczy limit o ${overBy}. Zapis wymaga wyraźnego potwierdzenia.`,
            });
          }
        }
        // Sprawdzamy tylko dodatki, których admin zamawia więcej niż dotąd (pozostałe już trzymają swoje sztuki).
        const increased = Object.fromEntries(Object.entries(addons).filter(([k, q]) => q > (prevAddons[k] ?? 0)));
        if (addonsLocked) await assertAddonStock(tx, reg.instanceId, addonDefs, increased, [], 'pl', {
          excludeRegistrationId: id, adminOverride: true, ignoreLimit: dto.options?.addonsOverLimit === true,
        });
        for (const op of ops(tx)) await op;
        // Zwolnione miejsca + ktoś czeka na liście → okno pierwszeństwa (maile po zatwierdzeniu, niżej).
        return spotsBefore ? openPriorityAfterRelease(tx, capInst, spotsBefore) : null;
      }, { maxWait: 10_000, timeout: 20_000 });
    } else {
      await this.prisma.$transaction(ops(this.prisma));
    }
    sendPriorityNoticeLater(this.prisma, this.notifications, priorityNotice);

    const updated = await this.prisma.registration.findUnique({
      where: { id },
      include: { participants: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
    });
    if (!updated) throw new NotFoundException('Registration not found');
    this.courseAccess.syncRegistrationSafe(id); // mógł się zmienić e-mail
    return { registration: this.mapToDto(updated), summary: priceResult };
  }

  // ── Strona zgłoszenia gościa (/z/:token): podgląd + zmiana / domówienie noclegu ─────────

  /** Dlaczego gość nie może sam zmienić noclegu (null = może). */
  private accommodationLock(reg: { status: string }, instance: { status: string; startsAt: Date }, cfg: PricingConfig | null): string | null {
    if (!hasAccommodation(cfg)) return 'NO_ACCOMMODATION';
    if (reg.status === 'CANCELLED') return 'CANCELLED';
    // Opłacone (przelew/online) — zmiana kwoty wymaga rozliczenia z organizatorem.
    if (reg.status === 'CONFIRMED') return 'PAID';
    if (instance.status !== 'OPEN') return 'CLOSED';
    if (instance.startsAt.getTime() <= Date.now()) return 'STARTED';
    return null;
  }

  private async loadByToken(token: string) {
    const reg = await this.prisma.registration.findUnique({
      where: { editToken: token },
      include: {
        participants: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
        instance: { include: { series: { include: { page: true } } } },
      },
    });
    if (!reg) throw new NotFoundException('Registration not found');
    return reg;
  }

  async getByManageToken(token: string) {
    const reg = await this.loadByToken(token);
    const inst = reg.instance;
    const rawCfg = (inst.pricingConfig ?? null) as unknown as PricingConfig | null;
    // Cennik w WALUCIE ZGŁOSZENIA — strona gościa liczy i pokazuje wszystko w niej.
    const cfg = pricingFor(rawCfg, reg.currency);
    const page = inst.series?.page as { slug?: string; locales?: unknown; theme?: unknown; paymentInfo?: unknown } | null | undefined;
    const c = (reg.contact ?? {}) as { firstName?: string; lastName?: string; email?: string };
    const n = reg.participants.length;
    const rooms = normalizeRooms((reg.roomsJson ?? []) as RoomsInput, n, null);
    return {
      id: reg.id,
      status: reg.status,
      locale: reg.locale,
      contact: { firstName: c.firstName ?? '', lastName: c.lastName ?? '', email: c.email ?? '' },
      participants: reg.participants.map((p: { type: string; firstName: string; lastName: string | null; age: number | null }) => ({
        type: p.type === 'ADULT' ? 'adult' : 'child',
        name: `${p.firstName} ${p.lastName ?? ''}`.trim(),
        age: p.age ?? 0,
      })),
      rooms,
      options: storedOptions(reg.optionsJson),
      discountCode: reg.discountCode ?? undefined,
      totalPrice: parseFloat(reg.totalPrice.toString()),
      currency: reg.currency,
      paymentMethod: reg.paymentMethod ?? undefined,
      event: {
        title: inst.title,
        startsAt: inst.startsAt.toISOString(),
        endsAt: inst.endsAt?.toISOString() ?? null,
        location: inst.location ?? null,
        slug: page?.slug ?? null,
        locales: page?.locales ?? null,
        theme: page?.theme ?? null,
      },
      // Cennik z poziomem cen z dnia zapisu (strona gościa liczy zmianę noclegu po tych samych cenach).
      pricing: pricingAt(cfg, warsawDate(reg.createdAt)),
      // Dane do przelewu właściwe dla waluty zgłoszenia. Waluta obca bez własnego rachunku → null
      // (strona pokazuje „dane prześle organizator”); waluta bazowa bez rachunku → pole pominięte (jak dotąd).
      ...(() => {
        const foreign = (normalizeCurrency(reg.currency) ?? baseCurrency(rawCfg)) !== baseCurrency(rawCfg);
        const details = transferDetailsFor(page?.paymentInfo, reg.currency, baseCurrency(rawCfg));
        return details || foreign ? { transfer: details, transferForeign: foreign } : {};
      })(),
      // Wolne pokoje dla TEGO zgłoszenia (jego własne pokoje wracają do puli).
      // Gość specjalny (pokoje z rezerwy) — bez ograniczeń puli publicznej.
      roomAvailability: (reg as { roomsReserved?: boolean }).roomsReserved
        ? {}
        : await instanceRoomAvailability(this.prisma, reg.instanceId, cfg, reg.id),
      // Zamówione dodatki z limitem (nazwy w języku zgłoszenia) — strona gościa tylko je pokazuje.
      addons: addonLines(eventAddons(cfg), storedOptions(reg.optionsJson).addons, reg.locale).map((a) => ({ id: a.id, name: a.name, qty: a.qty })),
      lock: this.accommodationLock(reg, inst, cfg),
      // „Deklaracje udziału” (np. ewangelizacja po rekolekcjach): pole TYLKO, gdy event ma włączoną deklarację.
      // Działa też dla zgłoszeń sprzed włączenia funkcji i po opłaceniu; `lock` per deklaracja mówi, czy gość może zmieniać.
      ...(await (async () => {
        const view = guestDeclarationsView(
          publicDeclarations(await readDeclarationsConfig(this.prisma, reg.instanceId)),
          { status: reg.status, participants: reg.participants as unknown as Array<{ id: string; type: string; firstName: string; lastName: string | null; declarations?: unknown }> },
        );
        return view ? { declarations: view } : {};
      })()),
    };
  }

  async updateAccommodationByToken(token: string, dto: { rooms: RoomsInput }) {
    const reg = await this.loadByToken(token);
    const inst = reg.instance;
    const cfg = pricingFor((inst.pricingConfig ?? null) as unknown as PricingConfig | null, reg.currency);
    const lock = this.accommodationLock(reg, inst, cfg);
    if (lock) throw coded(new ForbiddenException(`Nocleg nie może być teraz zmieniony (${lock}). Skontaktuj się z organizatorem.`), 'ACCOMMODATION_LOCKED');

    const n = reg.participants.length;
    const rooms = normalizeRooms(dto.rooms, n, cfg);
    assertRooms(rooms, n, cfg);
    // Gość specjalny (pokoje z rezerwy) nie jest ograniczany pulą publiczną.
    const stockChecked = !(reg as { roomsReserved?: boolean }).roomsReserved;
    if (stockChecked) {
      // Sprawdzenie wstępne (bez blokady); wiążące — niżej, w transakcji z blokadą eventu.
      await assertRoomStock(this.prisma, reg.instanceId, cfg, rooms, reg.id, reg.locale);
    }
    const limitedRooms = stockChecked && touchesRoomStock(cfg, rooms);
    const people = reg.participants.map((p: { type: string; age: number | null }) => ({ type: (p.type === 'ADULT' ? 'adult' : 'child') as 'adult' | 'child', age: p.age ?? 0 }));
    // Zachowujemy ręczną korektę admina (rabat / kwota ustalona z gościem).
    const priceResult = await this.pricing.quote(
      buildPriceInput(people, rooms, storedOptions(reg.optionsJson), reg.discountCode ?? undefined),
      reg.instanceId,
      reg.createdAt, // poziom cen z dnia zapisu
      reg.currency, // cennik waluty zgłoszenia
    );
    const before = normalizeRooms((reg.roomsJson ?? []) as RoomsInput, n, null);
    const oldTotal = parseFloat(reg.totalPrice.toString());

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const writes = (p: any) => [
      p.payment.updateMany({
        where: { registrationId: reg.id, status: 'PENDING' },
        data: { amount: priceResult.total, currency: priceResult.currency },
      }),
      p.registration.update({
        where: { id: reg.id },
        data: { roomsJson: rooms as unknown, totalPrice: priceResult.total, currency: priceResult.currency },
      }),
    ];
    if (limitedRooms) {
      // Nowy skład bierze pokój z limitem: blokada eventu + ponowne przeliczenie zajętości (bez własnych
      // pokoi tego zgłoszenia — wracają do puli) + zapis w jednej transakcji. Równoczesne nowe zgłoszenie
      // albo zmiana noclegu innego gościa nie weźmie tego samego ostatniego pokoju → 409, nic się nie zmienia.
      await this.prisma.$transaction(async (txc: unknown) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const tx = txc as any;
        await lockInstanceStock(tx, reg.instanceId);
        await assertRoomStock(tx, reg.instanceId, cfg, rooms, reg.id, reg.locale);
        for (const op of writes(tx)) await op;
      }, { maxWait: 10_000, timeout: 15_000 });
    } else {
      // Bez pokoju z limitem (także rezygnacja z noclegu / przejście na typ bez limitu): jak dotąd.
      await this.prisma.$transaction(writes(this.prisma));
    }

    const titleMap = inst.title as Record<string, string>;
    const c = (reg.contact ?? {}) as { firstName?: string; lastName?: string; email?: string };
    if (c.email) {
      this.notifications.sendAccommodationChanged({
        to: c.email,
        locale: reg.locale,
        registrationId: reg.id,
        eventTitle: titleFor(titleMap, mailLang(reg.locale)) || 'Event',
        totalPrice: priceResult.total,
        oldTotal,
        currency: priceResult.currency,
        paymentMethod: reg.paymentMethod ?? 'BANK_TRANSFER',
        accommodation: mailAccommodation(cfg, rooms, n, mailLang(reg.locale)),
        before: mailAccommodation(cfg, before, n, 'pl'),
        manageLink: manageRegistrationLink(reg.editToken),
        leaderDepositPct: cfg?.leaderDepositPct,
        guestName: `${c.firstName ?? ''} ${c.lastName ?? ''}`.trim(),
      }).catch(console.error);
    }
    return this.getByManageToken(token);
  }

  async findById(id: string, token?: string) {
    const reg = await this.prisma.registration.findUnique({
      where: { id },
      include: { participants: true, payments: { orderBy: { createdAt: 'desc' }, take: 1 }, assignments: { include: { room: { include: { roomType: true } } } } },
    });
    if (!reg) throw new NotFoundException('Registration not found');
    if (token && reg.editToken !== token) throw new ForbiddenException('Invalid token');
    return this.mapToDto(reg);
  }

  async update(id: string, token: string, dto: Partial<CreateRegistrationDto>) {
    const reg = await this.prisma.registration.findUnique({ where: { id } });
    if (!reg) throw new NotFoundException();
    if (reg.editToken !== token) throw new ForbiddenException('Invalid token');
    if (['CONFIRMED', 'CANCELLED'].includes(reg.status)) {
      throw new BadRequestException('Cannot edit registration in current status');
    }

    const updated = await this.prisma.registration.update({
      where: { id },
      data: {
        locale: dto.locale ?? reg.locale,
        contact: dto.contact ? mergeContact(reg.contact, dto.contact as unknown as Record<string, unknown>) : reg.contact as object,
        dietaryNotes: dto.dietaryNotes ?? reg.dietaryNotes ?? undefined,
      },
      include: { participants: true, payments: true },
    });
    this.courseAccess.syncRegistrationSafe(id);
    return this.mapToDto(updated);
  }

  async getIcs(id: string) {
    const reg = await this.prisma.registration.findUnique({
      where: { id },
      include: { instance: true },
    });
    if (!reg) throw new NotFoundException();
    const title = titleFor(reg.instance.title, reg.locale) || 'ICPE Event';
    return buildIcs({
      uid: `reg-${id}@icpemission.pl`,
      title,
      startsAt: reg.instance.startsAt,
      endsAt: reg.instance.endsAt,
      location: reg.instance.location ?? undefined,
      details: `Zgłoszenie REG-${id}`,
    });
  }

  async getGoogleCalendarUrl(id: string) {
    const reg = await this.prisma.registration.findUnique({
      where: { id },
      include: { instance: true },
    });
    if (!reg) throw new NotFoundException();
    const title = titleFor(reg.instance.title, reg.locale) || 'ICPE Event';
    return googleCalendarUrl({
      uid: `reg-${id}@icpemission.pl`,
      title,
      startsAt: reg.instance.startsAt,
      endsAt: reg.instance.endsAt,
      location: reg.instance.location ?? undefined,
      details: `Zgłoszenie REG-${id}`,
    });
  }

  async listForInstance(instanceId: string, status?: string, q?: string) {
    const statusSet = status ? contractStatusFilter(status) : undefined;
    // Mapa id pokoju → nazwa (z cennika instancji) do podsumowania pokoi w zgłoszeniu.
    const instance = await this.prisma.eventInstance.findUnique({
      where: { id: instanceId },
      select: { pricingConfig: true },
    });
    const roomNames = new Map<string, string>();
    const pcRooms =
      ((instance?.pricingConfig as { rooms?: Array<{ id: unknown; name: unknown }> })?.rooms) ?? [];
    // Nazwa pokoju może być stringiem (legacy) lub mapą { pl, en, it } → dla Personal OS bierzemy PL.
    const resolveName = (n: unknown): string => {
      if (n && typeof n === 'object') {
        const m = n as Record<string, string>;
        return m.pl ?? m.en ?? m.it ?? Object.values(m)[0] ?? '';
      }
      return String(n ?? '');
    };
    for (const r of pcRooms) roomNames.set(String(r.id), resolveName(r.name));

    const regs = await this.prisma.registration.findMany({
      where: {
        instanceId,
        ...(statusSet ? { status: { in: statusSet as never } } : {}),
        ...(q ? { OR: [
          { contact: { path: ['firstName'], string_contains: q } },
          { contact: { path: ['lastName'], string_contains: q } },
          { contact: { path: ['email'], string_contains: q } },
        ] } : {}),
      },
      include: {
        participants: true,
        payments: { orderBy: { createdAt: 'desc' }, take: 1 },
        assignments: { include: { room: true }, take: 1 },
      },
      orderBy: { createdAt: 'desc' },
    });
    return regs.map((r: Parameters<RegistrationsService['toContractRegistration']>[0]) =>
      this.toContractRegistration(r, roomNames),
    );
  }

  /** Mapowanie zgłoszenia → dokładny kontrakt Personal OS. */
  private toContractRegistration(
    reg: {
      id: string; instanceId: string; status: string; locale: string; contact: unknown;
      participants: Array<{ type: string; firstName: string; lastName: string; age: number | null; gender: string | null; dietary: string | null; declarations?: unknown }>;
      preferredRoomTypeId?: string | null;
      roomsJson?: unknown;
      optionsJson?: unknown;
      discountCode?: string | null;
      dietaryNotes?: string | null;
      totalPrice: { toString(): string }; currency: string; paymentMethod?: string | null;
      checkedInAt?: Date | null;
      roomLabel?: string | null;
      roomNote?: string | null;
      roomsReserved?: boolean | null;
      createdAt: Date;
      payments?: Array<{ status: string }>;
      assignments?: Array<{ room?: { label: string } | null }>;
    },
    roomNames?: Map<string, string>,
  ) {
    const c = (reg.contact ?? {}) as { firstName?: string; lastName?: string; email?: string; phone?: string; address?: string; parish?: string; community?: string; communityOther?: boolean; countryCode?: string };
    // Skomponowane pokoje (roomsJson) → czytelne podsumowanie typów pokoi.
    const comp = (Array.isArray(reg.roomsJson) ? reg.roomsJson : []) as Array<{ roomId?: string }>;
    const summaryParts = comp
      .map((rb) => roomNames?.get(String(rb.roomId)) ?? (rb.roomId ? String(rb.roomId) : ''))
      .filter(Boolean);
    // Event z pokojami (mapa nazw niepusta) → osoby bez pokoju opisujemy jako „bez noclegu".
    const inRooms = (comp as Array<{ participantIndexes?: unknown }>).reduce(
      (s, rb) => s + (Array.isArray(rb.participantIndexes) ? rb.participantIndexes.length : 0),
      0,
    );
    const noRoomCount = Math.max(0, reg.participants.length - inRooms);
    if (roomNames && roomNames.size > 0 && noRoomCount > 0) {
      summaryParts.push(summaryParts.length ? `bez noclegu: ${noRoomCount} os.` : 'bez noclegu');
    }
    const roomSummary = summaryParts.join(', ') + (reg.roomsReserved && summaryParts.length ? ' (rezerwa gości specjalnych)' : '');
    return {
      id: reg.id,
      instanceId: reg.instanceId,
      status: mapRegStatus(reg.status),
      locale: reg.locale,
      contact: {
        firstName: c.firstName ?? '',
        lastName: c.lastName ?? '',
        email: c.email,
        phone: c.phone,
        // Pola dodatkowe formularza (puste → pominięte): adres, parafia, wspólnota.
        ...(c.address ? { address: c.address } : {}),
        ...(c.parish ? { parish: c.parish } : {}),
        ...(c.community ? { community: c.community, communityOther: !!c.communityOther } : {}),
        // Kraj zamieszkania (ISO alpha-2) — decyduje o płatności online; brak = decyduje język.
        ...(normalizeCountryCode(c.countryCode) ? { countryCode: normalizeCountryCode(c.countryCode) } : {}),
      },
      participants: reg.participants.map((p) => ({
        type: mapParticipantType(p.type),
        firstName: p.firstName,
        lastName: p.lastName,
        age: p.age ?? undefined,
        gender: mapGender(p.gender),
        dietary: p.dietary ?? undefined,
        // Deklaracje udziału (id → { on, at, by }) — pole tylko, gdy uczestnik ma jakiś wpis.
        ...declarationsField(p.declarations),
      })),
      preferredRoomType: reg.preferredRoomTypeId ?? (roomSummary || undefined),
      assignedRoom: reg.assignments?.[0]?.room?.label ?? (roomSummary || undefined),
      roomSummary: roomSummary || undefined,
      // Ile osób jest bez noclegu (nocleg opcjonalny) — panel pokazuje „bez noclegu".
      withoutRoom: noRoomCount,
      totalPrice: num(reg.totalPrice),
      currency: reg.currency || 'EUR',
      paymentMethod: mapPaymentMethod(reg.paymentMethod),
      paymentStatus: mapPaymentStatus(reg.status, reg.payments?.[0]?.status),
      checkedInAt: reg.checkedInAt ? iso(reg.checkedInAt) : null,
      roomLabel: reg.roomLabel ?? null,
      roomNote: reg.roomNote ?? null,
      roomsReserved: !!reg.roomsReserved,
      createdAt: iso(reg.createdAt),
      // Do edycji przez admina: pełny skład pokoi + opcje + notatki.
      rooms: (Array.isArray(reg.roomsJson) ? reg.roomsJson : []) as Array<{ roomId: string; participantIndexes: number[] }>,
      options: storedOptions(reg.optionsJson),
      discountCode: reg.discountCode ?? undefined,
      dietaryNotes: reg.dietaryNotes ?? undefined,
    };
  }

  async updateStatus(id: string, status: string) {
    const updated = await this.prisma.registration.update({
      where: { id },
      data: { status: status as 'DRAFT' | 'PENDING_PAYMENT' | 'AWAITING_TRANSFER' | 'CONFIRMED' | 'WAITLIST' | 'CANCELLED' },
    });
    this.courseAccess.syncRegistrationSafe(id);
    return updated;
  }

  async markPaid(id: string) {
    await this.prisma.registration.update({ where: { id }, data: { status: 'CONFIRMED' } });
    this.courseAccess.syncRegistrationSafe(id);
    // Księgujemy brakującą resztę (wcześniejsze wpłaty częściowe zostają), a nie drugi raz całość.
    const reg = await this.prisma.registration.findUniqueOrThrow({ where: { id }, include: { payments: { where: { status: 'PAID' } } } });
    const total = parseFloat(reg.totalPrice.toString());
    // Suma netto: zwroty częściowe wpłat online pomniejszają „wpłacono”.
    const net = await netPaidByPayment(this.prisma, reg.payments as Array<{ id: string; amount: unknown; provider: string }>);
    const paid = [...net.values()].reduce((s, v) => s + v, 0);
    const rest = Math.round((total - paid) * 100) / 100;
    return this.prisma.payment.create({
      data: {
        registrationId: id,
        provider: 'manual',
        method: 'BANK_TRANSFER',
        amount: reg.payments.length === 0 ? reg.totalPrice : Math.max(0, rest),
        currency: reg.currency,
        status: 'PAID',
      },
    });
  }

  private mapToDto(reg: {
    id: string; instanceId: string; status: string; locale: string; contact: unknown;
    participants: Array<{ id: string; type: string; firstName: string; lastName: string; age: number | null; gender: string; dietary: string | null; declarations?: unknown }>;
    preferredRoomTypeId?: string | null; dietaryNotes?: string | null;
    totalPrice: { toString(): string }; currency: string; paymentMethod?: string | null;
    editToken: string; createdAt: Date;
    payments?: Array<{ status: string }>;
    assignments?: Array<{ room?: { roomType?: { name: unknown } } }>;
  }) {
    const paymentStatus = reg.payments?.[0]?.status ?? (reg.status === 'AWAITING_TRANSFER' ? 'AWAITING_TRANSFER' : 'PENDING');
    return {
      id: reg.id,
      instanceId: reg.instanceId,
      status: reg.status,
      locale: reg.locale,
      contact: reg.contact,
      participants: reg.participants.map(p => ({
        id: p.id,
        type: p.type === 'ADULT' ? 'adult' : 'child',
        firstName: p.firstName,
        lastName: p.lastName,
        age: p.age ?? 0,
        gender: p.gender === 'FEMALE' ? 'F' : p.gender === 'MALE' ? 'M' : 'other',
        dietary: p.dietary ?? undefined,
        ...declarationsField(p.declarations),
      })),
      preferredRoomId: reg.preferredRoomTypeId ?? undefined,
      dietaryNotes: reg.dietaryNotes ?? undefined,
      totalPrice: parseFloat(reg.totalPrice.toString()),
      currency: reg.currency,
      paymentMethod: reg.paymentMethod ?? undefined,
      paymentStatus,
      editToken: reg.editToken,
      createdAt: reg.createdAt.toISOString(),
    };
  }
}
