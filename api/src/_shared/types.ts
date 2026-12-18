/** Wspólne typy domenowe i DTO kontraktu API (frontend ↔ backend). */

export type Locale = 'pl' | 'en' | 'it' | 'ko' | 'zh';
export type Gender = 'F' | 'M' | 'other';
export type ParticipantType = 'adult' | 'child';

export type EventType = 'ONE_TIME' | 'EVERGREEN' | 'STANDALONE' | 'INVITE';
export type InstanceStatus = 'DRAFT' | 'OPEN' | 'CLOSED' | 'ARCHIVED';
/** LEADER_DEPOSIT = zaliczka (domyślnie 50%) u lidera wspólnoty ICPE + reszta gotówką na miejscu. */
export type PaymentMethod = 'ONLINE' | 'BANK_TRANSFER' | 'CASH' | 'LEADER_DEPOSIT';
export type PaymentStatus =
  | 'PENDING'
  | 'PAID'
  | 'AWAITING_TRANSFER'
  | 'FAILED'
  | 'REFUNDED';
export type RegistrationStatus =
  | 'DRAFT'
  | 'PENDING_PAYMENT'
  | 'AWAITING_TRANSFER'
  | 'CONFIRMED'
  | 'WAITLIST'
  | 'CANCELLED';

/** Tekst w językach eventu: PL/EN/IT jak dotąd, KO/ZH opcjonalne (brak → interfejs bierze EN). */
export type Localized = Record<'pl' | 'en' | 'it', string> & Partial<Record<'ko' | 'zh', string>>;

export interface Contact {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  address?: string;
  /** Parafia — gdy event pyta o parafię. */
  parish?: string;
  /** Wspólnota z listy albo nazwa wpisana ręcznie (wtedy communityOther = true). */
  community?: string;
  communityOther?: boolean;
  /**
   * Kraj zamieszkania zgłaszającego — kod ISO 3166-1 alpha-2 wielkimi literami (np. „PL”).
   * Decyduje o dostępności płatności online (Tpay tylko dla Polski); brak → decyduje język zgłoszenia.
   * Decyduje też o WALUCIE zgłoszenia (Polska → PLN, Europa → EUR, reszta świata → USD) — `currencies.ts`.
   */
  countryCode?: string;
}

export interface ParticipantDto {
  id?: string;
  type: ParticipantType;
  firstName: string;
  lastName?: string;
  age: number;
  gender: Gender;
  dietary?: string;
  /**
   * „Deklaracje udziału” w wydarzeniach towarzyszących (np. ewangelizacja po rekolekcjach) — `declarations.ts`.
   * Wejście (rejestracja, edycja admina): id deklaracji → `true` / `false`.
   * Wyjście (panel, Personal OS): id deklaracji → `{ on, at, by }`; pole tylko, gdy uczestnik ma jakiś wpis.
   */
  declarations?: Record<string, boolean | { on: boolean; at: string; by: 'guest' | 'admin' }>;
}

export interface RoomTypeDto {
  id: string;
  name: Localized | string;
  capacity: number;
  pricingModel: 'PER_PERSON' | 'PER_ROOM' | 'PER_PERSON_PER_NIGHT' | 'SINGLE_SUPPLEMENT';
  price: number;
  quantity: number;
}

export interface EventInstanceDto {
  id: string;
  seriesId: string;
  type: EventType;
  title: Localized | string;
  description?: Localized | string;
  startsAt: string; // ISO
  endsAt: string;
  /** Start zapisów (ISO). W przyszłości = strona widoczna, ale z licznikiem zamiast zapisu. */
  registrationOpensAt?: string | null;
  location?: string;
  nights: number;
  capacity: number | null;
  /** Twardy limit miejsc: po komplecie zapis jest odmawiany (409 EVENT_FULL), formularz → lista oczekujących. Brak / false = sam licznik. */
  hardCapacity?: boolean;
  /** Miejsca zarezerwowane dla zaproszonych z listy oczekujących (tylko liczba; tylko przy twardym limicie). */
  spotsReserved?: number;
  status: InstanceStatus;
  registeredCount: number;
  confirmedCount: number;
  /** wpłaty w walucie bazowej eventu (`currency`); inne waluty — w `revenueByCurrency` */
  revenue: number;
  currency: string;
  /** wpłaty per waluta (tylko waluty z wpłatami), np. { PLN: 12000, EUR: 840 } — bez sumowania walut */
  revenueByCurrency?: Record<string, number>;
  paymentMethods: PaymentMethod[];
  slug: string;
  /** Ukryty event: działa pod bezpośrednim linkiem /r/<slug>, ale nie ma go na publicznych listach. */
  unlisted?: boolean;
  /** Event zarchiwizowany (status wewnętrzny ARCHIVED; w `status` nadal CLOSED). Tylko odpowiedzi admina. */
  archived?: boolean;
}

export interface RegistrationDto {
  id: string;
  instanceId: string;
  status: RegistrationStatus;
  locale: Locale;
  contact: Contact;
  participants: ParticipantDto[];
  preferredRoomId?: string;
  assignedRoom?: string | null;
  dietaryNotes?: string;
  totalPrice: number;
  currency: string;
  paymentMethod?: PaymentMethod;
  paymentStatus: PaymentStatus;
  /** Suma zaksięgowanych wpłat (panel admina). */
  paidAmount?: number;
  /** Dostawcy zaksięgowanych wpłat zgłoszenia, np. ['tpay', 'panel'] (panel admina; kolumna „Metoda”). */
  paidProviders?: string[];
  /** Dostawcy wpłat zwróconych w całości, np. ['stripe'] (panel admina; „Stripe (zwrócono)”). */
  refundedProviders?: string[];
  /** Stan względem harmonogramu wpłat eventu (panel admina). */
  payment?: {
    total: number; paid: number; remaining: number; dueNow: number; overdue: number;
    nextDue: { id: string; label: string; dueDate: string; amount: number } | null;
    depositPaid: boolean; fullyPaid: boolean; hasPlan: boolean;
    schedule: Array<{ id: string; label: string; dueDate: string; atRegistration: boolean; cumulativePct: number; cumulativeAmount: number; amount: number }>;
  };
  /** Obecność: znacznik check-in (ISO) lub null, gdy nieobecny. */
  checkedInAt?: string | null;
  /** Zakwaterowanie: numer/nazwa przydzielonego pokoju i komentarz. */
  roomLabel?: string | null;
  roomNote?: string | null;
  /** Pokoje z puli zarezerwowanej dla gości specjalnych (ustawia admin). */
  roomsReserved?: boolean;
  createdAt: string;
  /** Do edycji przez admina: pełny skład pokoi + opcje + kod rabatowy. */
  rooms?: Array<{ roomId: string; participantIndexes: number[] }>;
  options?: {
    transport?: boolean;
    bedding?: boolean;
    /** dobrowolna darowizna na dofinansowanie pobytu innych (kwota w walucie eventu) */
    donation?: number;
    /** zamówione „dodatki z limitem”: id → liczba sztuk; `addonsAt`: id → chwila zamówienia (ISO) */
    addons?: Record<string, number>;
    addonsAt?: Record<string, string>;
    /** ręczna korekta ceny admina (rabat %, rabat kwotowy, kwota końcowa, notatka) */
    adjustment?: { discountPct?: number; discountAmount?: number; overrideTotal?: number; note?: string };
  };
  discountCode?: string;
}

/** Jeden pokój w komponowanym zgłoszeniu: typ pokoju + indeksy osób z `participants`. */
export interface RoomCompositionEntry {
  /** id typu pokoju (RoomType.id lub klucz z PricingConfig.rooms) */
  roomId: string;
  /** indeksy uczestników (pozycje w tablicy participants) przypisanych do tego pokoju */
  participantIndexes: number[];
}

/** Wejście publicznego POST /registrations. */
export interface CreateRegistrationDto {
  instanceId: string;
  locale: Locale;
  contact: Contact;
  participants: ParticipantDto[];
  /** komponowane pokoje — każdy z typem i listą przypisanych osób */
  rooms: RoomCompositionEntry[];
  dietaryNotes?: string;
  dietaryTags?: string[];
  options?: { transport?: boolean; bedding?: boolean; donation?: number; addons?: Record<string, number> };
  discountCode?: string;
  paymentMethod: PaymentMethod;
  consents: { rodo: boolean; regulamin: boolean };
  /** Token osobistego zaproszenia (link `/r/:slug?inv=`) — spina zaproszenie ze zgłoszeniem. */
  invitationToken?: string;
  /** Osobisty link z zaproszenia z listy oczekujących (`/r/:slug?wl=`) — miejsca zarezerwowane dla tego wpisu. */
  waitlistToken?: string;
  /** Klucz sesji formularza — zamyka wszystkie niedokończone zgłoszenia (leady) tej sesji. Opcjonalny. */
  leadKey?: string;
}

/** Skrót KPI dla dashboardu / karty Personal OS. */
export interface AdminSummaryDto {
  openInstances: number;
  registrationsToday: number;
  /** kwoty zgłoszeń potwierdzonych w PLN; inne waluty — w `revenueByCurrency` */
  revenue: number;
  currency: string;
  /** kwoty zgłoszeń potwierdzonych per waluta, np. { PLN: 52000, EUR: 2800, USD: 630 } */
  revenueByCurrency?: Record<string, number>;
  occupancyPct: number;
}
