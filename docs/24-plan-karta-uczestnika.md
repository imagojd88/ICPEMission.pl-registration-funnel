# 24 — Karta Uczestnika (wydarzenia kilkudniowe)

> Status: **PLAN, bez zmian w kodzie** (18.12.2026; decyzje Jacka Q1–Q3 wprowadzone tego samego dnia — D7, D8, D9). Przygotowany po przeczytaniu repozytorium (schemat Prisma, `ManageRegistration.tsx`, `registrations.service.ts`, Recepcja, plan 17, deklaracje udziału w toku).
> Oznaczenia: **[kod]** = sprawdzone w repozytorium, **[założenie]** = do potwierdzenia przez Jacka (sekcja 12).
> Powiązane: `17-plan-tablica-zakwaterowania.md` (pokoje, etap 0, etap 8 „Widok uczestnika”), `14-plan-potwierdzeni-przez-admina.md` (diety), `20/21` (płatności), deklaracje udziału (`shared/src/declarations.ts`, w toku).

---

## 1. Cel w jednym akapicie

Każde zgłoszenie na wydarzenie kilkudniowe dostaje **Kartę Uczestnika**: jedno miejsce, w którym gość widzi wszystko o swoim udziale i z czasem uzupełnia dane (podróż, prośba o transport z lotniska, paszport — u obcokrajowców), a organizator na tej samej karcie widzi te dane, dopisuje uwagi, akceptuje diety, przydziela pokój i nadaje zniżki. Karta **nie jest nowym systemem obok** — wyrasta z istniejącej strony zgłoszenia `/z/:token` i z panelu „Edytuj zgłoszenie”, korzysta z tych samych tabel i tych samych linków, które goście już dostają w mailach.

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
| Dodatki z limitem (`pricingConfig.addons`) | Cena w `computePrice`, limit sztuk, blokada `pg_advisory_xact_lock` | Nieużywane w v1 (transport nie jest sprzedawany w systemie, D8); zostaje jako opcja na przyszłość. |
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

**D3. Konfiguracja per event w osobnej tabeli `EventCard`** (jak `EventDeclarations` / `EventLanding`): włączane sekcje, terminy, pola paszportu, lotniska, prośba o transport i link partnera, termin umowny, widoczność pokoju. Event jednodniowy po prostu nie włącza karty — strona `/z/` wygląda jak dziś.

**D4. Dane wrażliwe osobno i szyfrowane.** Numery dokumentów w osobnej tabeli, szyfrowane w bazie (AES-256-GCM, klucz w zmiennej środowiskowej Render, bez nowych bibliotek — `node:crypto`), pokazywane zamaskowane, odsłaniane tylko adminowi z wpisem w dzienniku, kasowane automatycznie po wydarzeniu.

**D5. Wszystko addytywnie.** Nowe tabele i kolumny nullable — wchodzą przez `prisma db push` na starcie (jak dotąd). Wymagany **Manual Deploy `icpe-api`**.

**D6. Każda zmiana na karcie ma autora i czas** (`guest` / e-mail admina / pomocnik). Zmiana po terminie albo zmiana danych podróży wysyła adminowi powiadomienie (zbiorczo, nie przy każdym kliknięciu).

**D7. Terminy są umowne (decyzja Jacka 18.12.2026).** Termin uzupełnienia karty (dla UIM 31.07.2027, razem z ostatnią ratą) służy przypomnieniom i oznaczeniu „brakuje” — **nie blokuje edycji**. Gość może uzupełniać i zmieniać dane podróży i paszportu także później; zmiana po terminie jest tylko oznaczana w dzienniku i trafia do dziennego skrótu dla admina.

**D8. Transport z lotniska nie jest organizowany przez system (decyzja Jacka 18.12.2026).** Dane podróży to na razie **informacja dla organizatora**. Gość może zaznaczyć „Proszę o zorganizowanie transportu z/na lotnisko” — to zbiera listę chętnych; docelowo podłączymy zewnętrzny serwis przewozowy z programem partnerskim (link afiliacyjny na karcie i w mailu). Bez kursów, pojazdów i cen transferu w systemie.

**D9. Dane paszportowe tylko od obcokrajowców (decyzja Jacka 18.12.2026).** Sekcja dokumentu pojawia się wyłącznie przy osobach z obywatelstwem innym niż polskie (patrz 7.6).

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
│     Transport: prośba przekazana             │
│  💳 Do zapłaty: 2 340 zł do 31.07.2027        │
│  ✉ Wiadomość od organizatora (nowa)          │
└──────────────────────────────────────────────┘
```

### 4.2 Zakładki

| Zakładka | Co gość widzi | Co gość może zmienić |
|---|---|---|
| **Przegląd** | Status zgłoszenia, kompletność, pokój (gdy opublikowany), skrót diet, przyjazd/wyjazd i prośba o transport, najbliższa rata, nowe wiadomości | — |
| **Osoby** | Każda osoba: imię, wiek, dieta + **status** (czeka / zaakceptowana / prośba o kontakt + komentarz organizatora), obywatelstwo, paszport (zamaskowany — tylko obcokrajowcy), deklaracje udziału | Dieta (zmiana cofa status na „czeka”), obywatelstwo, dane paszportu, deklaracje (do ich terminu), „imię i nazwisko jak w paszporcie” (alfabet łaciński — ważne dla gości z Korei i Chin) |
| **Podróż** | Odcinki przyjazdu i wyjazdu; przy zaznaczonej prośbie o transport: informacja „Przekazaliśmy prośbę” / link do serwisu partnera (gdy podłączony) | Środek transportu, lotnisko, nr lotu, data i godzina, kto leci, pole **„Proszę o zorganizowanie transportu z/na lotnisko”** (liczba osób, bagaż ponadstandardowy, fotelik/podstawka dla dziecka), uwagi |
| **Nocleg** (gdy event ma nocleg) | Obecny wybór i cena; po publikacji: przydzielony pokój | Zmiana noclegu jak dziś (ta sama logika i blokady) |
| **Płatności** | Harmonogram rat, wpłaty, zniżki z nazwą („Zniżka rodzinna −10%”), płatność online, dane przelewu | Zapłata online (jak dziś) |
| **Wiadomości** | Wiadomości organizatora widoczne dla gościa (np. „Prosimy o kontakt w sprawie diety”) | — (v1 bez odpowiedzi w systemie; link mailto na info@icpemission.pl) |

### 4.3 Terminy i blokady

- Karta ma **termin umowny** (`dueDate`, dla UIM 31.07.2027): do niego liczą się przypomnienia i oznaczenia „brakuje”. **Po terminie edycja dalej działa** (D7); gość widzi łagodną informację „Termin minął — prosimy uzupełnić jak najszybciej”, a zmiana trafia do dziennika z flagą `afterDeadline`.
- Twardy termin (`editableUntil`) zostaje możliwy w konfiguracji tylko dla diet (ośrodek potrzebuje liczby porcji 1–2 tygodnie przed pobytem) i deklaracji (mają własny `changeUntil`); domyślnie wyłączony.
- Istniejące blokady zostają: `CANCELLED` blokuje wszystko; po zakończeniu wydarzenia karta jest tylko do odczytu; `STARTED` blokuje nocleg, ale **nie** podróż (np. zmiana lotu powrotnego w trakcie rekolekcji); `PAID` dziś blokuje zmianę noclegu — **nie blokuje** podróży ani paszportu.
- Zgłoszenie z listy rezerwowej (`WAITLIST`) widzi kartę bez sekcji Podróż (nie ma sensu kupować biletów).

### 4.4 Kompletność

Funkcja `cardCompleteness(config, registration)` w `shared/src/card.ts` (testowana, wspólna dla gościa, panelu i maili). Liczy tylko to, co w evencie jest **wymagane**: np. sposób przyjazdu i wyjazdu każdej osoby, obywatelstwo, paszport dla obcokrajowców, odpowiedź o dietach. Wynik: `{ done, total, missing: [{ key, participantId?, dueAt }] }`.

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
| **Przegląd** | Kompletność, flagi (dieta czeka, brak paszportu, prośba o transport, zmiana po terminie), link gościa, „Wyślij przypomnienie o karcie” |
| **Osoby i diety** | Dieta każdej osoby: **Akceptuj** / **Poproś o kontakt** (z komentarzem dla gościa) / **Zmień** (admin poprawia treść). Obywatelstwo; paszport (tylko obcokrajowcy): zamaskowany, „Pokaż” (zapis w dzienniku), edycja; przełącznik „poproś o paszport” dla wyjątków. Deklaracje. |
| **Podróż** | Odcinki gościa, edycja, prośba o transport i jej stan (`REQUESTED` → `HANDLED` z notatką, np. „przekazano do partnera 3.06”) |
| **Nocleg i pokój** | Wybór noclegu (jak dziś), **pokój** (`roomLabel` + komentarz) — do czasu tablicy z planu 17 pole tekstowe; potem link „Otwórz na tablicy” |
| **Finanse i zniżki** | Istniejąca sekcja „Cena” (rozbicie, rabat %, kwotowy, kwota końcowa) + **zniżki z katalogu eventu** (7.4), wpłaty, zwroty |
| **Notatki** | Wątek notatek: **wewnętrzne** (tylko panel; opcjonalnie widoczne w Recepcji) i **dla gościa** (pokazują się w zakładce Wiadomości + opcjonalny mail). Przypięcie notatki na górze karty. |
| **Historia** | Kto, co i kiedy zmienił na karcie (gość / admin / pomocnik) |

### 5.2 Nowe widoki zbiorcze (per event)

1. **„Diety do akceptacji”** — kolejka osób z dietą w stanie „czeka” (filtr: dieta, wiek), akceptacja jednym kliknięciem lub zbiorczo. Istniejące zestawienie „Diety i dodatki” dla ośrodka dostaje kolumnę statusu i ostrzeżenie „X diet niezaakceptowanych”.
2. **„Przyjazdy i wyjazdy”** (tylko informacja, D8) — oś czasu według dnia i lotniska/środka transportu: kto i kiedy przyjeżdża, ile osób, lot, godzina; osobna lista **„Prośby o transport”** z liczbą osób i potrzebami (foteliki, bagaż), oznaczanie „załatwione” z notatką, CSV. Pozwala zaplanować recepcję (kto dotrze późnym wieczorem) i przekazać listę serwisowi partnera.
3. **„Kompletność kart”** — tabela zgłoszeń z brakami, filtry („brak przylotu”, „brak dokumentu”, „dieta czeka”), **zbiorcze przypomnienie** mailem.
4. **Dashboard** — kafelek „Karty: 120/180 kompletnych, 14 diet czeka, 9 próśb o transport”.

### 5.3 Recepcja (`/desk`)

Karta zgłoszenia w Recepcji pokazuje (tylko odczyt): pokój, diety z akceptacją, przewidywaną godzinę przyjazdu, notatki oznaczone „pokaż w recepcji”. **Bez paszportów.** Nowy zakres `card.view` (domyślnie włączany razem z `participants.view`).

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
  // Prośba „Proszę o zorganizowanie transportu” (D8) — tylko zbieranie chętnych, bez kursów i cen.
  transportHelp   String    @default("NONE") // NONE | REQUESTED | HANDLED
  transportPersons Int?
  transportNeeds  Json?     // { childSeats, boosters, bigLuggage, wheelchair }
  transportNote   String?   // notatka organizatora, np. „przekazano do partnera 3.06”
  note            String?
  updatedBy       String    // 'guest' | e-mail admina
  createdAt       DateTime  @default(now())
  updatedAt       DateTime  @updatedAt

  @@index([registrationId])
}

// Paszport obcokrajowca (D9) — dane wrażliwe, numer zaszyfrowany.
model ParticipantDocument {
  participantId String   @id
  registrationId String
  kind          String   @default("PASSPORT") // PASSPORT (v1); pole zostaje na przyszłość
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
  citizenship     String?   // kod ISO kraju obywatelstwa („PL”, „IT”, „KR”); null = nie podano
  passportRequested Boolean? // ręczne „poproś o paszport” / „nie wymagaj” przez admina (wyjątki)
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
  dueDate?: string                      // termin UMOWNY (D7): przypomnienia i „brakuje”, bez blokady edycji
  sections: {
    travel?:    { enabled: boolean; required: 'none' | 'arrival' | 'both';
                  airports: { code: string; label: Text5 }[];          // KRK, KTW…
                  transportHelp?: { enabled: boolean;                  // „Proszę o zorganizowanie transportu”
                                    partnerUrl?: string;               // link afiliacyjny serwisu (gdy podłączony)
                                    partnerLabel?: Text5 } }
    documents?: { enabled: boolean; who: 'foreigners';                 // v1 tylko obcokrajowcy (D9)
                  required: boolean;
                  fields: ('number'|'issuingCountry'|'expiresOn'|'nameAsInDoc'|'birthDate')[];
                  purpose: Text5; retentionDaysAfterEvent: number }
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

### 7.2 Podróż i prośba o transport (D8)
- Lotniska podpowiadane na liście definiuje admin w konfiguracji eventu (dla UIM: Kraków KRK i Katowice KTW — te same co w broszurze); zawsze jest też „inne” i środki inne niż samolot (pociąg, autokar, samochód).
- Dane podróży są **informacją dla organizatora** — nic nie kosztują, nie zmieniają ceny ani rat.
- Pole **„Proszę o zorganizowanie transportu z/na lotnisko”** (EN: *Please arrange my airport transport*) przy każdym odcinku: liczba osób i potrzeby (foteliki, duży bagaż, wózek inwalidzki). Admin widzi listę próśb i oznacza je „załatwione” z notatką.
- **Serwis partnerski (później):** gdy Jacek wybierze przewoźnika z programem partnerskim, w konfiguracji wpisuje się link afiliacyjny i nazwę — przy zaznaczonej prośbie gość widzi przycisk „Zarezerwuj transfer u naszego partnera” (link z parametrami, jeśli partner je przyjmuje: lotnisko, data, godzina, liczba osób), ten sam link idzie w mailu. Nic w systemie się wtedy nie przebudowuje. Jeśli partner da API lub prowizję raportowaną po kodzie — osobny mały etap.
- Zmiana lotu przy prośbie oznaczonej „załatwione” → prośba wraca na `REQUESTED`, a zmiana trafia do dziennego skrótu dla admina („Kowalscy zmienili lot — sprawdź transport”).

### 7.3 Pokój
- Dziś: `roomLabel` + `roomNote` wpisywane w zakładce „Zakwaterowanie”. Karta pokazuje pokój gościowi **dopiero od daty publikacji** (`room.showToGuestFrom`) i opcjonalnie wysyła mail „Twój pokój”.
- Gdy powstanie tablica z planu 17, zapisuje do tego samego pola (`roomLabel` „w tle”, jak przewiduje plan 17) — karta nie wymaga zmian. Etap 8 planu 17 („Widok uczestnika”) **staje się częścią tego planu**.

### 7.4 Zniżki specjalne
- Dziś istnieje rabat ręczny (%, kwota, kwota końcowa, powód) [kod]. Brakuje **spójnych nazw** i raportu.
- Proponuję **katalog zniżek per event** (np. „Rodzina wielodzietna −10%”, „Duchowny — opłata formacyjna 0 zł”, „Wolontariusz −50%”), wybierany z listy na karcie; nadal można dodać rabat ręczny z powodem.
- Pole **„finansowana z”**: organizator / pula darowizn. Raport finansów pokazuje: zebrane darowizny, rozdysponowane na zniżki, pozostało. To domyka pomysł „dofinansowania pobytu kogoś, kogo nie stać” — darczyńcy wpłacają, organizator przydziela z tej samej puli.
- Gość widzi nazwę zniżki w zakładce Płatności (w swoim języku), **nie** widzi powodu wewnętrznego.
- Zniżka zmienia kwotę → przeliczenie rat (ta sama logika co rabat ręczny dziś) + wpis w dzienniku.

### 7.6 Kto jest obcokrajowcem (D9)
- Przy każdej osobie w karcie pole **„Obywatelstwo”** (lista krajów w języku karty, jak pole „Kraj” w lejku). Podpowiedź domyślna: kraj zamieszkania ze zgłoszenia — gość z Włoch ma od razu „Włochy”, z Polski „Polska”; gość poprawia, jeśli trzeba (Polak mieszkający w Niemczech, Koreańczyk mieszkający w Polsce).
- Obywatelstwo inne niż PL → sekcja paszportu się pojawia i liczy do kompletności. Polskie → sekcji nie ma, nic nie zbieramy.
- Wyjątki w panelu: przełącznik „poproś o paszport” / „nie wymagaj” (`passportRequested`).
- Podwójne obywatelstwo z polskim = traktujemy jak polskie (podpowiedź przy polu).

### 7.5 Notatki
- **Wewnętrzna**: tylko panel (opcjonalnie „pokaż w Recepcji”).
- **Dla gościa**: widoczna w zakładce Wiadomości; opcjonalnie mail z treścią w języku… wpisanym przez admina (bez automatycznego tłumaczenia w v1). Znacznik „przeczytano” po otwarciu karty.

---

## 8. Prywatność i bezpieczeństwo (dokumenty, dzieci)

1. **Zbieramy tylko to, czego ktoś realnie potrzebuje.** Decyzja: paszport **tylko od obcokrajowców** (D9), od Polaków żadnych danych dokumentu. Lista pól paszportu do ustalenia z ośrodkiem h2o (propozycja minimum: numer, kraj wydania, data ważności, imię i nazwisko jak w paszporcie; data urodzenia tylko jeśli ośrodek wymaga). Nie zbieramy skanów ani zdjęć dokumentów.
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
- `GET/PUT /admin/registrations/:id/travel` · `PATCH /admin/travel-legs/:lid/transport` (stan prośby + notatka)
- `GET  /admin/instances/:id/arrivals` · `…/arrivals.csv` · `…/transport-requests.csv` · `…/registration-list.xlsx` (meldunek obcokrajowców)
- `GET  /admin/instances/:id/card-completeness` · `POST …/card-reminders`
- `GET/POST/PATCH/DELETE /admin/registrations/:id/notes`

**Recepcja:** `GET /desk/…` rozszerzone o pola karty przy zakresie `card.view`.

**Maile (Resend, 5 języków):** `CARD_REMINDER` (przed terminem umownym i raz po nim, dopóki karta niekompletna), `CARD_NOTE_FOR_GUEST`, `DIET_NEEDS_CONTACT`, `ROOM_PUBLISHED`; do admina zbiorczo `CARD_CHANGES_DIGEST` (raz dziennie: zmiany lotów, nowe prośby o transport, zmiany po terminie). Mail potwierdzający zgłoszenie: przycisk „Zmień nocleg” → **„Twoja Karta Uczestnika”** (gdy karta włączona).

---

## 10. Etapy wdrożenia

Weryfikacja wg konwencji repo: `npx tsc --noEmit` (api, app), `vite build --outDir /tmp/…`, testy `node --test` w `shared/`, test przeglądarkowy na atrapie API. Każdy etap: push → **Manual Deploy `icpe-api`** → dopiero potem włączenie w evencie.

| Etap | Zakres | Praca | Kryteria akceptacji |
|---|---|---|---|
| **0. Fundament** | Wypchnięcie deklaracji udziału; **stabilne id uczestników** w `adminUpdate` i w sync zaproszeń (aktualizacja po id, dodawanie nowych, usuwanie tylko usuniętych) | 1 d | Edycja zgłoszenia w panelu nie zmienia `Participant.id`; deklaracje zostają przy osobie; testy przechodzą |
| **1. Model i konfiguracja** | Tabele z sekcji 6, `shared/src/card.ts` (typy, walidacja, `cardCompleteness`, etykiety 5 języków) + testy, edytor „Edytuj event ▸ Karta uczestnika” z `rev` | 1,5 d | Konfiguracja zapisuje się z ochroną wersji; kompletność liczona identycznie w testach dla 6 scenariuszy (osoba, para, rodzina, osobne loty, waitlista, anulowane) |
| **2. Karta gościa (MVP)** | `/z/:token` w zakładkach: Przegląd, Osoby (dieta + status, obywatelstwo, deklaracje), Podróż (z prośbą o transport), Nocleg (jak dziś), Płatności, Wiadomości; termin umowny i blokady; 5 języków; zmiana przycisku w mailu | 3 d | Gość z telefonu dodaje przylot rodziny i osobny odcinek jednej osoby; po terminie umownym edycja nadal działa i jest oznaczona w dzienniku; stare linki działają; 0 błędów JS |
| **3. Karta w panelu (MVP)** | Szuflada karty z zakładkami, akceptacja diet (pojedynczo i kolejka zbiorcza), notatki wewnętrzne / dla gościa, katalog zniżek + „finansowana z”, publikacja pokoju, historia | 3 d | Admin akceptuje 20 diet w kolejce; zniżka z katalogu przelicza raty; notatka dla gościa widoczna na karcie i w mailu |
| **4. Przyjazdy i prośby o transport** | Widok „Przyjazdy i wyjazdy”, lista próśb o transport ze stanem i notatką, CSV; pola na link partnera w konfiguracji (puste do czasu wyboru serwisu) | 1 d | Oś czasu grupuje przyloty po dniu i lotnisku; zmiana lotu przy prośbie „załatwione” wraca do „zgłoszona” i trafia do skrótu dla admina |
| **5. Paszporty obcokrajowców** | Obywatelstwo z podpowiedzią z kraju zamieszkania, szyfrowanie, maskowanie, odsłanianie z dziennikiem, wyjątki w panelu, lista meldunkowa, retencja w cronie, tekst informacyjny | 1,5–2 d | Polak nie widzi sekcji paszportu; numer w bazie nieczytelny; brak numeru w CSV zgłoszeń, PostHogu, ICPE Go; po terminie retencji dane znikają |
| **6. Przypomnienia i kompletność** | Widok „Kompletność kart”, przypomnienia przed terminami, zbiorcze wysyłanie, dzienny skrót zmian dla admina, kafelek na Dashboardzie | 1 d | Przypomnienie nie idzie do kompletnych ani anulowanych; ten sam gość nie dostaje dwóch w jednym dniu |
| **7. Recepcja** | Zakres `card.view`, fragment karty w Recepcji (bez paszportów) | 0,5–1 d | Pomocnik bez zakresu nie widzi karty; z zakresem widzi pokój, dietę, przyjazd, notatki „do recepcji” |
| **8. Pomoc i integracje** | Artykuły w „Pomocy” (karta, diety, transfery, dokumenty, zniżki), krótki handoff dla Personal OS (pola, których nie nadpisywać) | 0,5 d | Pomoc opisuje każdy nowy ekran |
| **9. (opcja) Konto gościa** | „Moje wydarzenia” w koncie (`GuestAccount`) → lista kart; zgodnie z planem 17 §11.3 | do oszacowania | — |

**Razem ok. 13–14 dni roboczych** (po decyzji D8 transfer jest prostszy o ok. 1 dzień). MVP (etapy 0–3) ok. 8,5 dnia. Podłączenie serwisu partnerskiego: wpis linku w konfiguracji, bez wdrożenia; integracja przez API partnera — osobno, jeśli będzie potrzebna.

**Kolejność a kalendarz UIM:** zapisy ruszają 16.01.2027, a dane podróży będą potrzebne latem 2027. Na start zapisów **nic z tego nie jest konieczne** — mail potwierdzający już prowadzi na `/z/:token`, więc karta „wyrośnie” pod tym samym linkiem później. Wcześniej warto mieć tylko **etap 0** (mniej ryzyka przy edycjach zgłoszeń od pierwszego dnia) i ewentualnie **katalog zniżek z etapu 3** (rodziny wielodzietne dostaną zniżki od razu po zapisie). Proponowany rytm: etap 0 przed 16.01; etapy 1–3 w lutym–marcu; przyjazdy i paszporty przed terminem drugiej raty (20.04.2027), żeby goście z zagranicy wpisywali loty, gdy je kupują.

---

## 11. Ryzyka

- **R1. Równoległa praca nad deklaracjami** w tych samych plikach (`schema.prisma`, `registrations.service.ts`, `ManageRegistration.tsx`). Najpierw push deklaracji, potem karta.
- **R2. Niestabilne id uczestników** — bez etapu 0 dokumenty, statusy diet i przypisania do lotów będą znikać po edycji w panelu.
- **R3. Strefy czasowe** — godziny lotów przechowujemy jako czas lokalny lotniska (tekst), nie jako UTC; daty i godziny pokazujemy tak, jak wpisał gość.
- **R4. Klucz szyfrujący** — utrata = utrata numerów dokumentów (do ponownego wpisania przez gości). Kopia klucza poza Renderem.
- **R5. Token w adresie** a analityka (sekcja 8 pkt 6) — sprawdzić przed włączeniem dokumentów.
- **R6. Rozmiar `ManageRegistration.tsx`** — rozbić na komponenty per zakładka (`components/card/*`), żeby nie powtórzyć 1000-liniowego pliku.
- **R7. Tłumaczenia KO / ZH / IT** — do przejrzenia przez osobę znającą język (terminologia katolicka tam, gdzie dotyczy).

---

## 12. Decyzje do podjęcia przez Jacka

| Nr | Pytanie | Propozycja domyślna |
|---|---|---|
| Q1 | ~~Transfer z lotniska~~ **ROZSTRZYGNIĘTE 18.12.2026:** dane podróży to na razie tylko informacja dla organizatora; opcja „Proszę o zorganizowanie transportu” (*Please arrange my airport transport*); później zewnętrzny serwis z programem partnerskim (D8) | — |
| Q2 | ~~Od kogo dane dokumentu~~ **ROZSTRZYGNIĘTE 18.12.2026:** paszport tylko od obcokrajowców (D9). Otwarte: które pola paszportu potrzebuje ośrodek h2o | Minimum: numer, kraj wydania, ważność, imię i nazwisko jak w paszporcie |
| Q3 | ~~Termin danych podróży~~ **ROZSTRZYGNIĘTE 18.12.2026:** 31.07.2027 (z ostatnią ratą), termin umowny — zmiany możliwe także później (D7) | — |
| Q1a | Który serwis transportowy z programem partnerskim? | Do wyboru przez Jacka, gdy będzie potrzebny |
| Q4 | Od kiedy goście widzą swój pokój? | Po zamknięciu planu zakwaterowania, ręczna publikacja + mail |
| Q5 | Co znaczy „akceptacja diety”? Czy „poproś o kontakt” wystarczy przy dietach nieobsługiwanych przez ośrodek? | Trzy stany: czeka / zaakceptowana / prośba o kontakt (z komentarzem) |
| Q6 | Katalog zniżek: jakie pozycje dla UIM? Czy zniżki dla rodzin wielodzietnych finansujemy z puli darowizn? | Katalog + rabat ręczny; pole „finansowana z” |
| Q7 | Czy potrzebny „list zapraszający” do wizy dla gości spoza UE? | Na razie poza zakresem; jeśli tak — przycisk „Potrzebuję listu” + generator PDF jako etap dodatkowy (1 d) |
| Q8 | Czy dodać „kontakt awaryjny” (imię, telefon) — przydatne przy dzieciach? | Opcjonalna sekcja, domyślnie wyłączona |
| Q9 | Czy pomocnik Recepcji ma widzieć notatki wewnętrzne? | Tylko te oznaczone „pokaż w Recepcji” |
