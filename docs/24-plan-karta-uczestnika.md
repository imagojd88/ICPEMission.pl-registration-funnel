# 24 — Karta Uczestnika (wydarzenia kilkudniowe)

> Status: **PLAN, bez zmian w kodzie** (18.12.2026). Przygotowany po przeczytaniu repozytorium (schemat Prisma, `ManageRegistration.tsx`, `registrations.service.ts`, Recepcja, plan 17, deklaracje udziału w toku).
> Oznaczenia: **[kod]** = sprawdzone w repozytorium, **[założenie]** = do potwierdzenia przez Jacka (sekcja 12).
> Powiązane: `17-plan-tablica-zakwaterowania.md` (pokoje, etap 0, etap 8 „Widok uczestnika”), `14-plan-potwierdzeni-przez-admina.md` (diety), `20/21` (płatności), deklaracje udziału (`shared/src/declarations.ts`, w toku).

---

## 1. Cel w jednym akapicie

Każde zgłoszenie na wydarzenie kilkudniowe dostaje **Kartę Uczestnika**: jedno miejsce, w którym gość widzi wszystko o swoim udziale i z czasem uzupełnia dane (podróż, transfer z lotniska, dokumenty), a organizator na tej samej karcie widzi te dane, dopisuje uwagi, akceptuje diety, przydziela pokój i nadaje zniżki. Karta **nie jest nowym systemem obok** — wyrasta z istniejącej strony zgłoszenia `/z/:token` i z panelu „Edytuj zgłoszenie”, korzysta z tych samych tabel i tych samych linków, które goście już dostają w mailach.

---

## 2. Stan zastany — na czym budujemy [kod]

| Element | Co już jest | Co z tego bierzemy |
|---|---|---|
| Strona gościa `/z/:editToken` (`ManageRegistration.tsx`, 345 linii) | Wydarzenie, uczestnicy, dodatki (odczyt), zmiana noclegu z przeliczeniem ceny, blokady (`lock`: PAID / CANCELLED / CLOSED / STARTED), dane przelewu, płatność online | **To jest zalążek karty.** Rozbudowujemy w zakładki, link w mailach się nie zmienia. |
| Linki w mailach | Mail potwierdzający ma przycisk/link „Zmień nocleg” → `/z/:token` | Ten sam link prowadzi do karty — **nie trzeba wysyłać nowych linków** już zapisanym. |
| `Registration` | `contact` (JSON), `dietaryNotes`, `roomLabel`, `roomNote`, `roomsReserved`, `optionsJson.adjustment` (rabat %, kwotowy, kwota końcowa, powód), klucze, obecność | Pokój i zniżki są już w modelu — karta je pokazuje i porządkuje. |
| `Participant` | `dietary` (tekst z etykietami), `declarations` (JSON, w toku), wiek, płeć | Dieta per osoba jest — brakuje **statusu akceptacji**. |
| Recepcja (`/desk`) | `EventStaffGrant` + zakresy (`checkin`, `payments`, `keys`, `requests`, `participants.view`), `RegistrationRequest` (DIET / EXTRA_BED / OTHER), `DeskActionLog` | Wzorzec zakresów i dziennika zmian; karta pokaże się też w Recepcji (tylko odczyt). |
| `EventDeclarations` | Konfiguracja per event w **osobnej tabeli** z `rev` (ochrona wersji), poza `pricingConfig` | **Ten sam wzorzec** dla konfiguracji karty. Deklaracje staną się sekcją karty. |
| Dodatki z limitem (`pricingConfig.addons`) | Cena w `computePrice`, limit sztuk, blokada `pg_advisory_xact_lock` | Gotowy mechanizm na **płatny transfer z limitem miejsc** (jeśli transfer będzie płatny). |
| Pula darowizn | `optionsJson.donation`, suma na Dashboardzie | Zniżki indywidualne mogą być **finansowane z puli** (sekcja 7.4). |
| `GuestAccount` | Logowanie panelu kursanta, `GET guest/me/registrations` | Opcjonalnie „Moje wydarzenia” → lista kart (etap 9, nie MVP). |

**Ważne braki, które karta ujawnia:**

1. **Niestabilne id uczestników [kod].** `adminUpdate()` (`registrations.service.ts`, ok. l. 546–547) i sync zaproszeń (`invitations.service.ts`, l. 975) przy każdej edycji **kasują i tworzą uczestników od nowa**. Deklaracje są dziś przenoszone po indeksie (`declNext[i]`), ale dane dokumentu, status diety czy przypisanie do lotu przypięte do `Participant.id` znikałyby po każdej edycji w panelu. To **etap 0** — wspólny z planem 17 (tam też był warunkiem wstępnym i nadal nie jest zrobiony).
2. **Deklaracje udziału są niezacommitowane** (stan repo 18.12.2026: zmienione `schema.prisma`, `registrations.service.ts`, nowe `api/src/declarations/`, `shared/src/declarations.ts`). Karta musi powstać **po** ich wypchnięciu, bo dotyka tych samych plików.
3. Diety to wolny tekst w `Participant.dietary` — akceptacja wymaga osobnego statusu (nie zmieniamy formatu diety).

---

## 3. Kluczowe decyzje projektowe

**D1. Jedna karta na zgłoszenie, z podkartami osób.** Link, płatności i pokój są per zgłoszenie (rodzina zapisuje się razem). Wewnątrz karty każda osoba ma swoją sekcję: dieta, dokument, deklaracje. Podróż jest „odcinkami”, które obejmują wybrane osoby — rodzina leci razem jednym wpisem, a mąż dolatujący dzień później dostaje osobny odcinek. Dzięki temu nie trzeba osobnych linków dla każdej osoby (v1).

**D2. Karta = rozbudowana strona `/z/:token`.** Żadnej nowej domeny ani logowania. Stare linki z maili działają. Konto gościa (`GuestAccount`) jest dodatkiem, nie warunkiem.

**D3. Konfiguracja per event w osobnej tabeli `EventCard`** (jak `EventDeclarations` / `EventLanding`): włączane sekcje, terminy, pola dokumentów, lotniska, opcje transferu, widoczność pokoju. Event jednodniowy po prostu nie włącza karty — strona `/z/` wygląda jak dziś.

**D4. Dane wrażliwe osobno i szyfrowane.** Numery dokumentów w osobnej tabeli, szyfrowane w bazie (AES-256-GCM, klucz w zmiennej środowiskowej Render, bez nowych bibliotek — `node:crypto`), pokazywane zamaskowane, odsłaniane tylko adminowi z wpisem w dzienniku, kasowane automatycznie po wydarzeniu.

**D5. Wszystko addytywnie.** Nowe tabele i kolumny nullable — wchodzą przez `prisma db push` na starcie (jak dotąd). Wymagany **Manual Deploy `icpe-api`**.

**D6. Każda zmiana na karcie ma autora i czas** (`guest` / e-mail admina / pomocnik). Zmiana po terminie albo zmiana danych podróży wysyła adminowi powiadomienie (zbiorczo, nie przy każdym kliknięciu).

---

## 4. Karta oczami gościa

### 4.1 Układ (telefon najpierw, 5 języków: PL / EN / IT / KO / ZH)

```
┌──────────────────────────────────────────────┐
│  KARTA UCZESTNIKA · United In Mission        │
│  22–27.08.2027 · h2o Kiczyce                 │
│  Zgłoszenie nr UIM-0123 · Kowalscy (5 osób)  │
│  ┌────────────────────────────────────────┐  │
│  │ Kompletność karty  ████████░░  4 z 5   │  │
│  │ ⚠ Brakuje: dane przylotu (do 31.07)    │  │
│  └────────────────────────────────────────┘  │
│ [Przegląd] [Osoby] [Podróż] [Płatności] [✉ 1]│
├──────────────────────────────────────────────┤
│ PRZEGLĄD                                     │
│  ✓ Udział potwierdzony                       │
│  🛏 Pokój: Domek 4, część A  (od 1.08)        │
│  🍽 Diety: 1 zaakceptowana, 1 czeka           │
│  ✈ Przylot: 21.08, KRK, LO 3921, 14:35       │
│     Transfer: potwierdzony, kurs 15:30       │
│  💳 Do zapłaty: 2 340 zł do 31.07.2027        │
│  ✉ Wiadomość od organizatora (nowa)          │
└──────────────────────────────────────────────┘
```

### 4.2 Zakładki

| Zakładka | Co gość widzi | Co gość może zmienić |
|---|---|---|
| **Przegląd** | Status zgłoszenia, kompletność, pokój (gdy opublikowany), skrót diet, przyjazd/wyjazd i transfer, najbliższa rata, nowe wiadomości | — |
| **Osoby** | Każda osoba: imię, wiek, dieta + **status** (czeka / zaakceptowana / prośba o kontakt + komentarz organizatora), dokument (zamaskowany), deklaracje udziału | Dieta (do terminu; zmiana cofa status na „czeka”), dokument, deklaracje (do ich terminu), opcjonalnie „imię i nazwisko jak w dokumencie” (alfabet łaciński — ważne dla gości z Korei i Chin) |
| **Podróż** | Odcinki przyjazdu i wyjazdu, transfer i jego status (zamówiony → potwierdzony → przydzielony do kursu, godzina i miejsce zbiórki) | Środek transportu, lotnisko, nr lotu, data i godzina, kto leci, „zamawiam transfer”, bagaż ponadstandardowy, fotelik/podstawka dla dziecka, uwagi |
| **Nocleg** (gdy event ma nocleg) | Obecny wybór i cena; po publikacji: przydzielony pokój | Zmiana noclegu jak dziś (ta sama logika i blokady) |
| **Płatności** | Harmonogram rat, wpłaty, zniżki z nazwą („Zniżka rodzinna −10%”), płatność online, dane przelewu | Zapłata online (jak dziś) |
| **Wiadomości** | Wiadomości organizatora widoczne dla gościa (np. „Prosimy o kontakt w sprawie diety”) | — (v1 bez odpowiedzi w systemie; link mailto na info@icpemission.pl) |

### 4.3 Terminy i blokady

- Każda sekcja ma w konfiguracji **„edytowalne do”** (data, czas polski, włącznie — jak `changeUntil` w deklaracjach). Po terminie: tylko odczyt + „Zmiany po terminie: napisz do organizatora”.
- Istniejące blokady zostają: `CANCELLED` blokuje wszystko; `STARTED` (po rozpoczęciu) blokuje wszystko poza podglądem; `PAID` dziś blokuje zmianę noclegu — **nie blokuje** podróży ani dokumentów.
- Zgłoszenie z listy rezerwowej (`WAITLIST`) widzi kartę bez sekcji Podróż (nie ma sensu kupować biletów).

### 4.4 Kompletność

Funkcja `cardCompleteness(config, registration)` w `shared/src/card.ts` (testowana, wspólna dla gościa, panelu i maili). Liczy tylko to, co w evencie jest **wymagane**: np. przylot i wyjazd każdej osoby, dokument dla osób dorosłych, odpowiedź o dietach. Wynik: `{ done, total, missing: [{ key, participantId?, dueAt }] }`.

---

## 5. Karta oczami organizatora (panel)

### 5.1 Szuflada karty w „Zgłoszeniach”

Klik w zgłoszenie otwiera dziś szczegóły / „Edytuj zgłoszenie”. Proponuję jeden widok **„Karta”** z zakładkami (istniejąca edycja staje się jedną z nich, nic nie znika):

```
Kowalscy (5) · UIM-0123 · CONFIRMED · 4/5 ⚠ brak przylotu
[Przegląd] [Osoby i diety] [Podróż] [Nocleg i pokój] [Finanse i zniżki] [Notatki 3] [Historia]
```

| Zakładka | Akcje admina |
|---|---|
| **Przegląd** | Kompletność, flagi (dieta czeka, brak dokumentu, transfer bez kursu, zmiana po terminie), link gościa, „Wyślij przypomnienie o karcie” |
| **Osoby i diety** | Dieta każdej osoby: **Akceptuj** / **Poproś o kontakt** (z komentarzem dla gościa) / **Zmień** (admin poprawia treść). Dokument: zamaskowany, „Pokaż” (zapis w dzienniku), edycja. Deklaracje. |
| **Podróż** | Odcinki gościa, edycja, status transferu, przypisanie do kursu |
| **Nocleg i pokój** | Wybór noclegu (jak dziś), **pokój** (`roomLabel` + komentarz) — do czasu tablicy z planu 17 pole tekstowe; potem link „Otwórz na tablicy” |
| **Finanse i zniżki** | Istniejąca sekcja „Cena” (rozbicie, rabat %, kwotowy, kwota końcowa) + **zniżki z katalogu eventu** (7.4), wpłaty, zwroty |
| **Notatki** | Wątek notatek: **wewnętrzne** (tylko panel; opcjonalnie widoczne w Recepcji) i **dla gościa** (pokazują się w zakładce Wiadomości + opcjonalny mail). Przypięcie notatki na górze karty. |
| **Historia** | Kto, co i kiedy zmienił na karcie (gość / admin / pomocnik) |

### 5.2 Nowe widoki zbiorcze (per event)

1. **„Diety do akceptacji”** — kolejka osób z dietą w stanie „czeka” (filtr: dieta, wiek), akceptacja jednym kliknięciem lub zbiorczo. Istniejące zestawienie „Diety i dodatki” dla ośrodka dostaje kolumnę statusu i ostrzeżenie „X diet niezaakceptowanych”.
2. **„Przyjazdy i transfery”** — oś czasu według dnia i lotniska: kto przylatuje, ile osób, kto zamówił transfer. Tworzenie **kursów** (pojazd, godzina odjazdu z lotniska, miejsca, kierowca, telefon), przeciąganie lub zaznaczanie odcinków do kursu, ostrzeżenie o przepełnieniu i o locie lądującym później niż odjazd kursu. Wydruk / CSV dla kierowcy (imię, nazwisko, liczba osób, lot, godzina, telefon zgłaszającego). Mail do gościa „Twój transfer: zbiórka 15:30, hala przylotów, tabliczka ICPE” w jego języku.
3. **„Kompletność kart”** — tabela zgłoszeń z brakami, filtry („brak przylotu”, „brak dokumentu”, „dieta czeka”), **zbiorcze przypomnienie** mailem.
4. **Dashboard** — kafelek „Karty: 120/180 kompletnych, 14 diet czeka, 9 transferów bez kursu”.

### 5.3 Recepcja (`/desk`)

Karta zgłoszenia w Recepcji pokazuje (tylko odczyt): pokój, diety z akceptacją, godzinę przyjazdu i transfer, notatki oznaczone „pokaż w recepcji”. **Bez dokumentów.** Nowy zakres `card.view` (domyślnie włączany razem z `participants.view`), opcjonalnie `transfers.view` dla osoby koordynującej kierowców.

---

## 6. Model danych (addytywnie)

```prisma
// Konfiguracja karty per event — osobna tabela jak EventDeclarations / EventLanding
// (poza pricingConfig i poza wierszem instancji zwracanym publicznie). Kształt: CardConfig z shared/src/card.ts.
model EventCard {
  instanceId String   @id
  enabled    Boolean  @default(false)
  config     Json
  rev        Int      @default(0)
  updatedBy  String?
  createdAt  DateTime @default(now())
  updatedAt  DateTime @updatedAt
}

// Odcinek podróży: przyjazd albo wyjazd, dla wybranych osób zgłoszenia.
model TravelLeg {
  id              String    @id @default(cuid())
  registrationId  String
  direction       String    // ARRIVAL | DEPARTURE
  mode            String    // PLANE | TRAIN | BUS | CAR | OTHER
  // Lot: kod lotniska z listy eventu (KRK, KTW, …) albo OTHER + tekst
  airport         String?
  carrier         String?
  flightNo        String?   // „LO 3921” — normalizowany: wielkie litery, jedna spacja
  fromPlace       String?   // skąd (miasto / lotnisko wylotu) — pomocniczo
  // Czas LOKALNY miejsca przylotu/odlotu jako tekst „2027-08-21T14:35” + strefa z lotniska.
  // Unikamy przesunięć stref (goście z Korei wpisują godzinę z biletu).
  localTime       String
  timeZone        String    @default("Europe/Warsaw")
  participantIds  String[]  // puste = całe zgłoszenie
  transfer        String    @default("NONE") // NONE | REQUESTED | CONFIRMED | ASSIGNED | CANCELLED
  transferPersons Int?
  transferNeeds   Json?     // { childSeats, boosters, bigLuggage, wheelchair }
  shuttleId       String?
  note            String?
  updatedBy       String    // 'guest' | e-mail admina
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt

  @@index([registrationId])
  @@index([shuttleId])
}

// Kurs transferu ustalony przez organizatora.
model Shuttle {
  id         String   @id @default(cuid())
  instanceId String
  direction  String   // ARRIVAL | DEPARTURE
  airport    String
  departsAt  String   // czas lokalny „2027-08-21T15:30”
  seats      Int
  vehicle    String?
  driver     String?
  driverPhone String?
  meetingPoint Json?  // tekst w 5 językach
  note       String?
  createdAt  DateTime @default(now())
  updatedAt  DateTime @updatedAt

  @@index([instanceId, direction, departsAt])
}

// Dokument tożsamości — dane wrażliwe, numer zaszyfrowany.
model ParticipantDocument {
  participantId String   @id
  registrationId String
  kind          String   // ID_CARD | PASSPORT | OTHER
  numberEnc     String   // AES-256-GCM: iv.ciphertext.tag (base64url); klucz CARD_DATA_KEY na Render
  numberLast4   String   // do maskowania „•••• 4821”
  issuingCountry String?
  nationality   String?
  expiresOn     String?  // RRRR-MM-DD
  nameAsInDoc   String?  // imię i nazwisko jak w dokumencie (alfabet łaciński)
  birthDate     String?  // tylko jeśli ośrodek wymaga
  updatedBy     String
  updatedAt     DateTime @updatedAt
  createdAt     DateTime @default(now())

  @@index([registrationId])
}

// Notatki organizatora (wewnętrzne albo widoczne dla gościa).
model RegistrationNote {
  id             String    @id @default(cuid())
  registrationId String
  participantId  String?
  body           String    @db.Text
  visibility     String    @default("INTERNAL") // INTERNAL | GUEST
  showAtDesk     Boolean   @default(false)
  pinned         Boolean   @default(false)
  mailedAt       DateTime?
  readByGuestAt  DateTime?
  createdBy      String
  createdAt      DateTime  @default(now())
  updatedAt      DateTime  @updatedAt

  @@index([registrationId, createdAt])
}

// Dziennik karty: kto, co, kiedy (także odsłonięcia numeru dokumentu). Bez treści wrażliwych.
model CardChangeLog {
  id             String   @id @default(cuid())
  instanceId     String
  registrationId String
  participantId  String?
  section        String   // TRAVEL | DOCUMENT | DIET | ROOM | DISCOUNT | NOTE | DECLARATION | DOC_REVEAL
  action         String
  actor          String   // 'guest' | e-mail admina / pomocnika
  afterDeadline  Boolean  @default(false)
  detail         Json?    // np. { from: 'LO 3921', to: 'LO 3923' } — NIGDY numer dokumentu
  createdAt      DateTime @default(now())

  @@index([registrationId, createdAt])
  @@index([instanceId, createdAt])
}
```

**Nowe kolumny w `Participant`** (nullable):
```prisma
  dietStatus      String?   // null = brak diety | PENDING | ACCEPTED | NEEDS_CONTACT
  dietReviewNote  String?   // komentarz organizatora widoczny dla gościa
  dietReviewedBy  String?
  dietReviewedAt  DateTime?
```

**Nowa kolumna w `Registration`:** `cardRemindedAt DateTime?` (ostatnie przypomnienie o karcie — żeby nie spamować).

**Zniżki** — bez nowej tabeli: rozszerzenie istniejącego `optionsJson.adjustment` o listę pozycji z katalogu (7.4). Silnik wyceny (`shared/src/pricing.ts`) liczy je w tym samym miejscu co dziś rabat ręczny.

**`CardConfig` (`shared/src/card.ts`, lustro w `api/src/_shared/`):**
```ts
interface CardConfig {
  version: 1
  sections: {
    travel?:    { enabled: boolean; required: 'none' | 'arrival' | 'both'; editableUntil?: string;
                  airports: { code: string; label: Text5 }[];          // KRK, KTW…
                  transfer?: { enabled: boolean; untilDate?: string; addonId?: string;  // płatny = dodatek z limitem
                               windows?: { direction; airport; from: string; to: string }[] } }
    documents?: { enabled: boolean; who: 'adults' | 'all' | 'foreigners'; required: boolean;
                  fields: ('kind'|'number'|'issuingCountry'|'nationality'|'expiresOn'|'nameAsInDoc'|'birthDate')[];
                  editableUntil?: string; purpose: Text5; retentionDaysAfterEvent: number }
    diets?:     { review: boolean; editableUntil?: string }
    room?:      { showToGuestFrom?: string; mailOnPublish: boolean }
    notes?:     { enabled: boolean }
  }
  discounts?: { id: string; label: Text5; kind: 'pct' | 'amount'; value: number;
                fundedBy: 'organizer' | 'donation_pool' }[]
  reminders?: { daysBefore: number[] }   // np. [14, 3] przed każdym terminem
}
```

---

## 7. Zasady szczegółowe

### 7.1 Diety — akceptacja
- Gość wpisuje lub zmienia dietę → `dietStatus = PENDING` (jeśli `review` włączone).
- Admin: **Akceptuj** (`ACCEPTED`), **Poproś o kontakt** (`NEEDS_CONTACT` + komentarz → gość widzi go na karcie i dostaje mail), **Zmień i akceptuj**.
- Prośba o dietę zgłoszona w Recepcji (`RegistrationRequest` kind DIET) po rozwiązaniu ustawia dietę osoby jako `ACCEPTED` (spina dwa dzisiejsze miejsca).
- Zestawienie dla ośrodka liczy jak dziś, ale ostrzega o dietach „czeka” i „kontakt”.

### 7.2 Podróż i transfer
- Lotniska i okna transferu definiuje admin w konfiguracji eventu (dla UIM: Kraków KRK i Katowice KTW — te same co w broszurze).
- Gość zamawia transfer przy odcinku podróży; jeśli godzina wypada poza oknem — komunikat „transfer w tych godzinach nie kursuje, napisz do organizatora”, zamówienie zapisuje się jako prośba.
- **Płatny transfer** [założenie, decyzja Q1]: definiowany jako istniejący **dodatek z limitem** (cena, limit miejsc, blokada wyścigu). Zamówienie po rejestracji przelicza `totalPrice` i niezapłacone raty tak, jak dziś zmiana noclegu na `/z/`. Bez nowego mechanizmu cen.
- Kurs ma liczbę miejsc; przypisanie ponad limit wymaga potwierdzenia „mimo to”.
- Zmiana lotu przez gościa, gdy odcinek jest już w kursie → status wraca na `REQUESTED`, admin dostaje powiadomienie „Kowalscy zmienili lot — sprawdź kurs 15:30”.

### 7.3 Pokój
- Dziś: `roomLabel` + `roomNote` wpisywane w zakładce „Zakwaterowanie”. Karta pokazuje pokój gościowi **dopiero od daty publikacji** (`room.showToGuestFrom`) i opcjonalnie wysyła mail „Twój pokój”.
- Gdy powstanie tablica z planu 17, zapisuje do tego samego pola (`roomLabel` „w tle”, jak przewiduje plan 17) — karta nie wymaga zmian. Etap 8 planu 17 („Widok uczestnika”) **staje się częścią tego planu**.

### 7.4 Zniżki specjalne
- Dziś istnieje rabat ręczny (%, kwota, kwota końcowa, powód) [kod]. Brakuje **spójnych nazw** i raportu.
- Proponuję **katalog zniżek per event** (np. „Rodzina wielodzietna −10%”, „Duchowny — opłata formacyjna 0 zł”, „Wolontariusz −50%”), wybierany z listy na karcie; nadal można dodać rabat ręczny z powodem.
- Pole **„finansowana z”**: organizator / pula darowizn. Raport finansów pokazuje: zebrane darowizny, rozdysponowane na zniżki, pozostało. To domyka pomysł „dofinansowania pobytu kogoś, kogo nie stać” — darczyńcy wpłacają, organizator przydziela z tej samej puli.
- Gość widzi nazwę zniżki w zakładce Płatności (w swoim języku), **nie** widzi powodu wewnętrznego.
- Zniżka zmienia kwotę → przeliczenie rat (ta sama logika co rabat ręczny dziś) + wpis w dzienniku.

### 7.5 Notatki
- **Wewnętrzna**: tylko panel (opcjonalnie „pokaż w Recepcji”).
- **Dla gościa**: widoczna w zakładce Wiadomości; opcjonalnie mail z treścią w języku… wpisanym przez admina (bez automatycznego tłumaczenia w v1). Znacznik „przeczytano” po otwarciu karty.

---

## 8. Prywatność i bezpieczeństwo (dokumenty, dzieci)

1. **Zbieramy tylko to, czego ktoś realnie potrzebuje.** Przed włączeniem sekcji dokumentów trzeba ustalić z ośrodkiem h2o, jakich danych wymaga przy meldunku (często: tylko cudzoziemcy, tylko dorośli, tylko numer i kraj). Konfiguracja pozwala ustawić `who` i listę pól. Nie zbieramy skanów ani zdjęć dokumentów.
2. **Szyfrowanie numeru** w bazie (`CARD_DATA_KEY`, 32 bajty, w zmiennych Render `icpe-api`; utrata klucza = utrata numerów, więc kopia w menedżerze haseł). Pozostałe pola dokumentu zwykłym tekstem.
3. **Maskowanie:** gość i panel widzą `•••• 4821`. Pełny numer: przycisk „Pokaż” tylko dla ról SUPER_ADMIN / ADMIN, wpis `DOC_REVEAL` w dzienniku. Gość po zapisie widzi zamaskowany numer i może go zastąpić nowym (nie odczytuje pełnego — chroni to przed podejrzeniem przez osobę, której link został przekazany).
4. **Retencja:** automat kasuje `ParticipantDocument` po `retentionDaysAfterEvent` (domyślnie 30) od końca eventu — w tym samym cronie, który dziś sprząta leady.
5. **Eksport dla ośrodka:** osobny przycisk „Lista meldunkowa (CSV/XLSX)”, tylko admin, z wpisem w dzienniku. Dokumenty **nigdy** w zwykłym eksporcie zgłoszeń, w PostHogu, w API ICPE Go, w Personal OS ani w mailach.
6. **Link `/z/:token` daje dostęp do danych osobowych.** Dziś to akceptowalne (dane zgłoszenia), ale przy dokumentach warto: (a) nie wysyłać tokenu do analityki (sprawdzić, że PostHog nie zapisuje pełnego URL — tryb cookieless zapisuje `$current_url`!), (b) dodać nagłówek `Referrer-Policy: no-referrer` na stronie karty, (c) opcjonalnie „Wyślij nowy link” unieważniający stary token. **Punkt (a) warto sprawdzić niezależnie od karty.**
7. **Informacja dla gościa (RODO):** krótki tekst przy sekcji dokumentów „po co, kto zobaczy, kiedy usuniemy” w 5 językach; pole `purpose` w konfiguracji. Treść polityki prywatności — Jacek (jak przy kursach).
8. Diety mogą być danymi o zdrowiu — status i komentarz diety nie trafiają do analityki ani do ekranu na żywo.

---

## 9. API (szkic)

**Gość (token):**
- `GET  /registrations/manage/:token` — rozszerzony o `card` (konfiguracja publiczna, kompletność, odcinki, dokumenty zamaskowane, statusy diet, pokój po publikacji, notatki dla gościa).
- `PUT  /registrations/manage/:token/travel` — pełna lista odcinków (idempotentnie).
- `PUT  /registrations/manage/:token/participants/:pid/document`
- `PUT  /registrations/manage/:token/participants/:pid/diet`
- `PUT  /registrations/manage/:token/declarations` (istnieje, w toku)
- `POST /registrations/manage/:token/notes/read`

**Admin (`JwtAuthGuard`):**
- `GET/PUT /admin/instances/:id/card-config` (z `rev`, 409 przy starej wersji)
- `GET  /admin/registrations/:id/card` · `GET …/card/history`
- `PATCH /admin/participants/:pid/diet-review` · `POST /admin/instances/:id/diets/accept` (zbiorczo)
- `GET  /admin/participants/:pid/document/reveal` (log) · `PUT …/document`
- `GET/PUT /admin/registrations/:id/travel`
- `GET/POST/PATCH/DELETE /admin/instances/:id/shuttles` · `PUT …/shuttles/:sid/legs`
- `GET  /admin/instances/:id/transfers.csv` · `…/registration-list.xlsx` (meldunek)
- `GET  /admin/instances/:id/card-completeness` · `POST …/card-reminders`
- `GET/POST/PATCH/DELETE /admin/registrations/:id/notes`

**Recepcja:** `GET /desk/…` rozszerzone o pola karty przy zakresie `card.view`.

**Maile (Resend, 5 języków):** `CARD_REMINDER`, `CARD_NOTE_FOR_GUEST`, `DIET_NEEDS_CONTACT`, `TRANSFER_CONFIRMED`, `ROOM_PUBLISHED`; do admina zbiorczo `CARD_CHANGES_DIGEST` (raz dziennie: zmiany lotów, zmiany po terminie). Mail potwierdzający zgłoszenie: przycisk „Zmień nocleg” → **„Twoja Karta Uczestnika”** (gdy karta włączona).

---

## 10. Etapy wdrożenia

Weryfikacja wg konwencji repo: `npx tsc --noEmit` (api, app), `vite build --outDir /tmp/…`, testy `node --test` w `shared/`, test przeglądarkowy na atrapie API. Każdy etap: push → **Manual Deploy `icpe-api`** → dopiero potem włączenie w evencie.

| Etap | Zakres | Praca | Kryteria akceptacji |
|---|---|---|---|
| **0. Fundament** | Wypchnięcie deklaracji udziału; **stabilne id uczestników** w `adminUpdate` i w sync zaproszeń (aktualizacja po id, dodawanie nowych, usuwanie tylko usuniętych) | 1 d | Edycja zgłoszenia w panelu nie zmienia `Participant.id`; deklaracje zostają przy osobie; testy przechodzą |
| **1. Model i konfiguracja** | Tabele z sekcji 6, `shared/src/card.ts` (typy, walidacja, `cardCompleteness`, etykiety 5 języków) + testy, edytor „Edytuj event ▸ Karta uczestnika” z `rev` | 1,5 d | Konfiguracja zapisuje się z ochroną wersji; kompletność liczona identycznie w testach dla 6 scenariuszy (osoba, para, rodzina, osobne loty, waitlista, anulowane) |
| **2. Karta gościa (MVP)** | `/z/:token` w zakładkach: Przegląd, Osoby (dieta + status, deklaracje), Podróż (bez kursów), Nocleg (jak dziś), Płatności, Wiadomości; terminy i blokady; 5 języków; zmiana przycisku w mailu | 3 d | Gość z telefonu dodaje przylot rodziny i osobny odcinek jednej osoby; po terminie tylko odczyt; stare linki działają; 0 błędów JS |
| **3. Karta w panelu (MVP)** | Szuflada karty z zakładkami, akceptacja diet (pojedynczo i kolejka zbiorcza), notatki wewnętrzne / dla gościa, katalog zniżek + „finansowana z”, publikacja pokoju, historia | 3 d | Admin akceptuje 20 diet w kolejce; zniżka z katalogu przelicza raty; notatka dla gościa widoczna na karcie i w mailu |
| **4. Transfery** | Okna transferu, płatny transfer jako dodatek, widok „Przyjazdy i transfery”, kursy, CSV/wydruk dla kierowcy, mail potwierdzający | 2 d | Kurs 8 miejsc nie przyjmie 9. osoby bez potwierdzenia; zmiana lotu cofa transfer do „zamówiony” i trafia do zestawienia admina |
| **5. Dokumenty** | Szyfrowanie, maskowanie, odsłanianie z dziennikiem, lista meldunkowa, retencja w cronie, tekst informacyjny | 1,5–2 d | Numer w bazie nieczytelny; brak numeru w CSV zgłoszeń, PostHogu, ICPE Go; po terminie retencji dokumenty znikają |
| **6. Przypomnienia i kompletność** | Widok „Kompletność kart”, przypomnienia przed terminami, zbiorcze wysyłanie, dzienny skrót zmian dla admina, kafelek na Dashboardzie | 1 d | Przypomnienie nie idzie do kompletnych ani anulowanych; ten sam gość nie dostaje dwóch w jednym dniu |
| **7. Recepcja** | Zakres `card.view` / `transfers.view`, fragment karty w Recepcji (bez dokumentów) | 0,5–1 d | Pomocnik bez zakresu nie widzi karty; z zakresem widzi pokój, dietę, przyjazd, notatki „do recepcji” |
| **8. Pomoc i integracje** | Artykuły w „Pomocy” (karta, diety, transfery, dokumenty, zniżki), krótki handoff dla Personal OS (pola, których nie nadpisywać) | 0,5 d | Pomoc opisuje każdy nowy ekran |
| **9. (opcja) Konto gościa** | „Moje wydarzenia” w koncie (`GuestAccount`) → lista kart; zgodnie z planem 17 §11.3 | do oszacowania | — |

**Razem ok. 14–15 dni roboczych.** MVP (etapy 0–3) ok. 8,5 dnia.

**Kolejność a kalendarz UIM:** zapisy ruszają 16.01.2027, a dane podróży będą potrzebne latem 2027. Na start zapisów **nic z tego nie jest konieczne** — mail potwierdzający już prowadzi na `/z/:token`, więc karta „wyrośnie” pod tym samym linkiem później. Wcześniej warto mieć tylko **etap 0** (mniej ryzyka przy edycjach zgłoszeń od pierwszego dnia) i ewentualnie **katalog zniżek z etapu 3** (rodziny wielodzietne dostaną zniżki od razu po zapisie). Proponowany rytm: etap 0 przed 16.01; etapy 1–3 w lutym–marcu; transfery i dokumenty przed terminem drugiej raty (20.04.2027), żeby goście z zagranicy wpisywali loty, gdy je kupują.

---

## 11. Ryzyka

- **R1. Równoległa praca nad deklaracjami** w tych samych plikach (`schema.prisma`, `registrations.service.ts`, `ManageRegistration.tsx`). Najpierw push deklaracji, potem karta.
- **R2. Niestabilne id uczestników** — bez etapu 0 dokumenty, statusy diet i przypisania do lotów będą znikać po edycji w panelu.
- **R3. Strefy czasowe** — godziny lotów przechowujemy jako czas lokalny lotniska (tekst), nie jako UTC; porównania z kursami tylko w obrębie jednego lotniska.
- **R4. Klucz szyfrujący** — utrata = utrata numerów dokumentów (do ponownego wpisania przez gości). Kopia klucza poza Renderem.
- **R5. Token w adresie** a analityka (sekcja 8 pkt 6) — sprawdzić przed włączeniem dokumentów.
- **R6. Rozmiar `ManageRegistration.tsx`** — rozbić na komponenty per zakładka (`components/card/*`), żeby nie powtórzyć 1000-liniowego pliku.
- **R7. Tłumaczenia KO / ZH / IT** — do przejrzenia przez osobę znającą język (terminologia katolicka tam, gdzie dotyczy).

---

## 12. Decyzje do podjęcia przez Jacka

| Nr | Pytanie | Propozycja domyślna |
|---|---|---|
| Q1 | Transfer z lotniska: w cenie czy płatny? Kto wozi — my (wynajęty bus), ośrodek czy taxi na zamówienie? | Płatny, jako dodatek z limitem miejsc; kursy w ustalonych oknach (np. 21.08 i 22.08 12:00–20:00 z KRK i KTW, wyjazd 27.08) |
| Q2 | Jakich danych dokumentu wymaga ośrodek h2o i od kogo (wszyscy / dorośli / cudzoziemcy)? | Zapytać ośrodek; do odpowiedzi sekcja dokumentów wyłączona |
| Q3 | Termin uzupełnienia danych podróży | 31.07.2027 (razem z ostatnią ratą), edycja przylotu do 14.08 |
| Q4 | Od kiedy goście widzą swój pokój? | Po zamknięciu planu zakwaterowania, ręczna publikacja + mail |
| Q5 | Co znaczy „akceptacja diety”? Czy „poproś o kontakt” wystarczy przy dietach nieobsługiwanych przez ośrodek? | Trzy stany: czeka / zaakceptowana / prośba o kontakt (z komentarzem) |
| Q6 | Katalog zniżek: jakie pozycje dla UIM? Czy zniżki dla rodzin wielodzietnych finansujemy z puli darowizn? | Katalog + rabat ręczny; pole „finansowana z” |
| Q7 | Czy potrzebny „list zapraszający” do wizy dla gości spoza UE? | Na razie poza zakresem; jeśli tak — przycisk „Potrzebuję listu” + generator PDF jako etap dodatkowy (1 d) |
| Q8 | Czy dodać „kontakt awaryjny” (imię, telefon) — przydatne przy dzieciach? | Opcjonalna sekcja, domyślnie wyłączona |
| Q9 | Czy pomocnik Recepcji ma widzieć notatki wewnętrzne? | Tylko te oznaczone „pokaż w Recepcji” |
