# Kontrakt API — ICPE Registration (app ↔ api)

Bazowy URL: `VITE_API_URL` (dev: `http://localhost:3000`). Format: JSON. Typy DTO: `@icpe/shared` (`shared/src/types.ts`). Wycena: `@icpe/shared` (`computePrice`).

## Publiczne (lejek rejestracji)
| Metoda | Ścieżka | Wejście | Wyjście |
|---|---|---|---|
| GET | `/r/:slug` | — | `EventInstanceDto` (aktualna otwarta edycja) |
| GET | `/r/:slug/config?locale=` | — | konfiguracja formularza (pola, pokoje `RoomTypeDto[]`, cennik `PricingConfig`, języki) |
| POST | `/pricing/quote` | `PriceInput` | `PriceResult` |
| POST | `/registrations` | `CreateRegistrationDto` (od 2026-11-25 z opcjonalnym `leadKey`) | `{ registration: RegistrationDto, summary: PriceResult, payment: {...} }` |
| POST | `/registrations/leads` | `{ instanceId, email, firstName, lastName?, locale?, step?, leadKey? }` | `{ ok: true }` — „rozpoczęte zgłoszenie” (jedno przypomnienie po 3 h); nic nie ujawnia |
| GET | `/registrations/:id?token=` | — | `RegistrationDto` (magic-link) |
| PUT | `/registrations/:id?token=` | `CreateRegistrationDto` (partial) | `RegistrationDto` |
| GET | `/registrations/:id/calendar.ics` | — | `text/calendar` |
| GET | `/registrations/:id/calendar/google` | — | 302 → Google Calendar |
| POST | `/payments/:regId/checkout` (auth, od 25.11.2026) | `{ method }` | `{ redirectUrl }` (mock) / dane przelewu — tylko admin / token serwisowy; lejek jej nie używa |
| POST | `/payments/webhook/:provider` | payload operatora | 200 (nic nie księguje) |
| GET | `/payments/config` | — | `{ providers: string[] }` — dostawcy płatności online; w trybie `mock` `[]` |
| GET | `/registrations/manage/:token/payments` | — | rozliczenie, harmonogram, granice kwot `{ due, min, max }`, wpłaty, ostatnia próba, `online: { available, provider, reason }` |
| POST | `/registrations/manage/:token/pay` | `{ mode: 'due' \| 'remaining' \| 'custom', amount? }` | `{ redirectUrl, amount, currency }` — kwotę liczy serwer |
| POST | `/payments/webhook/tpay` | powiadomienie Tpay (`x-www-form-urlencoded` + `X-JWS-Signature`) | tekst `TRUE` (200) / `FALSE` (400 zła weryfikacja, 500 błąd po naszej stronie) |
| POST | `/attendance/check-in` | `{ token, occurrenceId, status }` | 200 |

## Standalone event (bez noclegu, bezpłatny — RSVP)
Event typu `STANDALONE`. `GET /r/:slug/config` zwraca `type: "STANDALONE"` i `isStandalone: true` → frontend pokazuje prosty ekran RSVP zamiast lejka.

| Metoda | Ścieżka | Wejście | Wyjście |
|---|---|---|---|
| POST | `/rsvp` | `{ instanceId, name, email?, response: "YES"\|"NO", locale? }` | `{ id, response, editToken, calendar:{ google } }` |
| GET | `/rsvp/:id?token=` | — | `{ id, instanceId, name, email?, response, locale }` |
| PUT | `/rsvp/:id?token=` | `{ name?, response? }` | `{ id, response }` |
| GET | `/rsvp/:id/calendar.ics` | — | `text/calendar` |
| GET | `/rsvp/:id/calendar/google` | — | 302 → Google Calendar |
| GET | `/admin/instances/:id/rsvps` (auth) | — | `{ total, yes, no, items:[{ id,name,email?,response,locale,createdAt }] }` |

Jeden RSVP na (event, e-mail) — ponowny zapis z tym samym e-mailem aktualizuje odpowiedź. Bez e-maila tworzy nowy wpis. RSVP dozwolone tylko dla edycji serii typu `STANDALONE`.

## Konta gości
`POST /auth/guest/register` · `POST /auth/guest/login` · `POST /auth/guest/magic-link` · `GET /guest/me/registrations` · `PUT /guest/me/profile`

## Admin (JWT admina LUB token serwisowy Bearer)
| Metoda | Ścieżka | Opis |
|---|---|---|
| GET | `/admin/summary` | `AdminSummaryDto` (KPI dashboardu / Personal OS) |
| POST/PUT | `/admin/series[/:id]` | tworzenie/edycja serii (one-time/evergreen) |
| POST | `/admin/series/:id/page` | konfiguracja generatora strony |
| POST | `/admin/series/:id/publish` | publikacja |
| GET | `/admin/instances?status=` | `EventInstanceDto[]` — od 2026-11-25 z opcjonalnymi polami `unlisted: boolean` (ukryty event; lista admina i Personal OS nadal go zwraca) i `archived: boolean` (event zarchiwizowany; `status` zostaje `CLOSED`) |
| GET | `/admin/instances/:id` | edycja + `roomTypes[]` + obłożenie (+ opcjonalne `unlisted`) |
| PATCH | `/admin/instances/:id` | edycja pól instancji; przyjmuje m.in. opcjonalne `unlisted: boolean` |
| POST | `/admin/instances/:id/clone` | klon edycji |
| POST | `/admin/instances/:id/room-types` | dodanie typu pokoju |
| POST | `/admin/instances/:id/rooms` | generowanie puli pokoi |
| PUT | `/admin/instances/:id/pricing` | progi wiekowe, opcje, rabaty (`PricingConfig`) |
| GET | `/admin/instances/:id/registrations?status=&q=` | `RegistrationDto[]` — od 2026-11-25 z opcjonalnym `paidProviders: string[]` (dostawcy zaksięgowanych wpłat, np. `["tpay","panel"]`); `paidAmount` jest pomniejszone o zwroty |
| PATCH | `/admin/registrations/:id/status` | `{ status }` |
| POST | `/admin/registrations/:id/mark-paid` | ręczne potwierdzenie przelewu |
| POST | `/admin/registrations/:id/assign-room` | `{ roomId }` |
| POST | `/admin/payments/:paymentId/refund` | zwrot wpłaty Tpay — TYLKO JWT pełnego admina (token serwisowy → 403); szczegóły niżej |
| POST | `/admin/payments/refunds/:refundId/resolve` | `{ outcome: 'done' \| 'failed' }` — rozstrzygnięcie zwrotu „do wyjaśnienia”; nic nie wysyła do Tpay; TYLKO JWT pełnego admina |
| GET | `/admin/instances/:id/export.xlsx` | eksport listy |
| POST | `/admin/meetings` + `/admin/attendance/:recordId` | moduł obecności |

## Auth
- Admin: `POST /auth/admin/login` → `{ accessToken, refreshToken }` (JWT). Guard `JwtAuthGuard` + role.
- Token serwisowy (Personal OS): nagłówek `Authorization: Bearer <SERVICE_TOKEN>`, scope `admin:read`/`admin:write`, akceptowany przez ten sam guard co JWT na `/admin/*`.

## Tryby dev
- `PAYMENTS_MODE=mock` (domyślnie) → płatności online wyłączone (`GET /payments/config` zwraca `[]`); `checkout` zwraca fałszywy `redirectUrl`, webhook symulowany endpointem `/payments/dev/confirm/:regId` (oba tylko dla admina).
- `PAYMENTS_MODE=tpay` → płatności online przez Tpay (BLIK · szybki przelew), tylko dla zgłoszeń z Polski; zmienne `TPAY_*` i `API_PUBLIC_URL` — patrz `docs/20-plan-wdrozenie-tpay.md`. Admin: `GET /admin/payments/online-status` (auth) — stan konfiguracji bez wartości kluczy.
- `MAIL_MODE=log` → maile logowane do konsoli.

## Ukryty event (`EventInstance.unlisted`, 2026-11-25)
- Pole opcjonalne, domyślnie `false`. Zmiana wyłącznie addytywna — klient, który pola nie zna, działa jak dotąd.
- `unlisted: true` = event działa normalnie pod bezpośrednim linkiem (`GET /r/:slug`, `GET /r/:slug/config`, rejestracja, płatności, maile, strona zgłoszenia, recepcja), ale jest pomijany na listach publicznych: `GET /events` (strona główna rejestracji), `GET /site/events/upcoming` (icpemission.pl) i `GET /icpe-go/events`.
- Listy z autoryzacją (`GET /admin/instances`, `GET /admin/instances/:id`, `GET /admin/summary`, recepcja) zwracają event jak zwykle; `/admin/instances*` dokłada pole `unlisted`.
- Zapis: `PATCH /admin/instances/:id` z `{ unlisted: boolean }`; opcjonalnie `unlisted: true` w `POST /admin/series`. Klon (`POST /admin/instances/:id/clone`) dziedziczy flagę.
- `GET /r/:slug` (pole instancji) i `GET /r/:slug/config` zwracają `unlisted` — publiczny lejek dokłada na tej podstawie `<meta name="robots" content="noindex">`.

## Zwroty wpłat Tpay z panelu (2026-11-25)
- `POST /admin/payments/:paymentId/refund`, body `{ amount?: number, reason?: string, notifyGuest?: boolean }`. Bez `amount` = cała pozostała (niezwrócona) kwota wpłaty; `notifyGuest` domyślnie `true` (mail „Zwróciliśmy wpłatę”). Kwotę sprawdza serwer: > 0, ≤ (kwota wpłaty − zwroty wykonane), co do grosza.
- Warunki: wpłata `provider = 'tpay'`, status `PAID`, PLN, tryb `tpay` skonfigurowany, brak zwrotu w toku. Błędy: 400 (kwota, wpłata nie do zwrotu, odmowa Tpay — z komunikatem), 403 (token serwisowy), 404, 409 (zwrot tej wpłaty w toku / do wyjaśnienia albo stan zmienił się w trakcie), 503 (Tpay nieskonfigurowany).
- Odpowiedź 200: `{ ok, uncertain, refundId, amount, guestMail?: 'sent' | 'skipped' | 'failed', registrationId, payments[], summary }` (jak `GET /admin/registrations/:id/payments`). `uncertain: true` = Tpay nie potwierdził zwrotu (przekroczony czas); nic nie zaksięgowano, zwrot czeka na rozstrzygnięcie (`…/resolve`), kolejne zwroty tej wpłaty są zablokowane.
- Model: tabela `PaymentRefund` (osobny wiersz na zwrot; statusy `PENDING` / `DONE` / `UNCERTAIN` / `FAILED`; źródło `panel` / `tpay-notification`). „Wpłacono” = wpłaty `PAID` − zwroty `DONE`; wpłata zwrócona w całości ma `Payment.status = REFUNDED` (tak samo po powiadomieniu `chargeback`).
- Pola dodane (wszystkie opcjonalne, addytywne): w `GET /admin/registrations/:id/payments` wiersz wpłaty ma `refunds[] { id, amount, reason, status, source, by, createdAt }`, `refundedAmount`, `netAmount`, `refundState` (`NONE` / `PARTIAL` / `FULL`), `refundable`, `refundInFlight`; w `GET /registrations/manage/:token/payments` wiersz wpłaty ma `refunded` i `refunds[] { amount, date }`; recepcja (`/desk/…/payments`) — `refundedAmount`.

## Kraj zamieszkania zgłaszającego i flaga kodów rabatowych (2026-11-25)
- `contact.countryCode` (opcjonalne) — kod ISO 3166-1 alpha-2, wielkie litery (np. `PL`). `POST /registrations` przyjmuje też małe litery (zamienia na wielkie), puste traktuje jak brak; inna wartość (nazwa kraju, 3 litery) → 400. Zmiana wyłącznie addytywna — bez pola wszystko działa jak dotąd.
- Płatność online (Tpay): NAJPIERW kraj (`PL` → dostępna; inny kraj → niedostępna niezależnie od języka), dopiero gdy kraju brak — język zgłoszenia (`locale`). Jedna reguła (`onlineProviderFor`) dla lejka, `GET /registrations/manage/:token/payments`, tworzenia płatności i przycisków „Zapłać online” w mailach.
- `PATCH /admin/registrations/:id`: `contact.countryCode` z kodem zapisuje kraj, pusty tekst usuwa zapisany kraj. Odpowiedzi ze zgłoszeniem (`contact`) zwracają `countryCode`, gdy jest zapisany.
- `GET /r/:slug/config` zwraca `hasDiscountCodes: boolean` — czy event ma aktywny kod rabatowy (lejek ukrywa pole „Kod rabatowy”, gdy nie ma).

## Panel admina — dodatki z 2026-11-25 (wyłącznie addytywne)
Istniejące trasy i kształty odpowiedzi kontraktu Personal OS bez zmian. Nowe pola są opcjonalne, nowe trasy niczego nie zastępują.

### Niedokończone zgłoszenia: klucz sesji formularza (`leadKey`)
- `POST /registrations/leads` i `POST /registrations` przyjmują opcjonalne `leadKey` — losowy tekst 16–64 znaków `[A-Za-z0-9_-]`, tworzony w przeglądarce gościa (jeden na event i sesję formularza). Wartość w innym formacie jest ignorowana.
- Z kluczem: lead tej sesji **zmienia adres**, gdy gość poprawi e-mail (nie powstaje drugi), a wysłane zgłoszenie zamyka lead pod adresem zgłoszenia **oraz** wszystkie leady z tym kluczem. Bez klucza (starszy front) działa jak dotąd — po samym adresie.
- Klucz nie jest tokenem z linku przypomnienia (`GET /registrations/leads/:token`) i nie daje dostępu do żadnych danych; odpowiedź `POST /registrations/leads` to zawsze `{ ok: true }`.
- Cron przypomnień pomija lead, gdy w evencie jest aktywne (nieanulowane) zgłoszenie na ten sam adres po normalizacji (małe litery, bez białych znaków). Bez dopasowań po nazwisku ani „podobnych” adresach.
- Baza: `RegistrationLead.sessionKey String?` (+ indeks `instanceId, sessionKey`).

### Archiwizacja eventu
- `PATCH /admin/instances/:id` z `{ status: 'ARCHIVED' }` — tylko dla eventu, który nie jest `OPEN` (otwarty → 400 „Najpierw zamknij event”). Powrót: `{ status: 'CLOSED' }`.
- `GET /admin/instances` i `GET /admin/instances/:id` zwracają `archived: boolean`; pole `status` nadal `OPEN | CLOSED` (zarchiwizowany = `CLOSED`), więc klient, który pola nie zna, widzi event jak zamknięty.

### Zgłoszenie: szczegóły dla admina, przywracanie, trwałe usuwanie danych testowych
| Metoda | Ścieżka | Kto | Opis |
|---|---|---|---|
| GET | `/admin/registrations/:id/detail` | tylko JWT admina (token serwisowy → 403) | `{ id, internalStatus, status, manageToken, manageUrl, currency, totalPrice, paidAmount, payments: { count, testCount, realCount }, canRestore, canDeletePermanently, deleteBlocker }` — jedyna odpowiedź admina z tokenem strony gościa (`/z/<token>`) |
| POST | `/admin/registrations/:id/restore` | JWT admina lub token serwisowy | body `{ force?: boolean }`. Tylko zgłoszenie `CANCELLED` (inaczej 400). Brak miejsc / pokoi i brak `force` → 200 `{ ok: false, needsConfirm: true, warnings[], nextInternalStatus }`, nic nie zmienia. Sukces → `{ ok: true, internalStatus, status, warnings[] }`. Bez maila do gościa |
| POST | `/admin/registrations/:id/delete-permanently` | tylko JWT admina | body `{ confirm: 'USUŃ' }`. Serwer odmawia (400), gdy zgłoszenie nie jest anulowane albo ma jakąkolwiek nietestową wpłatę; 409 przy zwrocie w toku. Usuwa trwale zgłoszenie z uczestnikami, wpłatami testowymi, próbami płatności, zwrotami, prośbami i wpisami dzienników |
| DELETE | `/admin/payments/:paymentId/test` | tylko JWT admina | trwale usuwa wpłatę **testową Tpay** (`provider = 'tpay'` i znacznik testu na wpłacie oraz na próbie `OnlinePayment`) z jej próbą i zwrotami; 400 dla każdej innej wpłaty; 409 przy zwrocie w toku. Przelicza status zgłoszenia (może cofnąć `CONFIRMED` → oczekuje na wpłatę). Odpowiedź jak `GET /admin/registrations/:id/payments` + `{ ok, deleted, internalStatus }`. Nic nie wysyła do Tpay |

- Status po przywróceniu: sprzed anulowania, jeśli był `WAITLIST` albo `CONFIRMED` (`Registration.statusBeforeCancel`, zapisywane przez `PATCH /admin/registrations/:id/status` przy anulowaniu); w pozostałych przypadkach z wpłat — reguła `syncStatus` (zadatek przy harmonogramie, całość bez niego) → `CONFIRMED`, inaczej `PENDING_PAYMENT` / `AWAITING_TRANSFER` wg metody.
- `PATCH /admin/registrations/:id/status` — kształt bez zmian; nieistniejące zgłoszenie zwraca teraz 404 (wcześniej błąd 500 z bazy).
- Usunięcia są zapisywane w logu serwera (kto, id zgłoszenia / wpłaty, liczby usuniętych wierszy) — bez danych osobowych gościa.

### Recepcja w panelu: dziennik działań i prośby dodatkowe
| Metoda | Ścieżka | Opis |
|---|---|---|
| GET | `/admin/instances/:id/desk-log?actor=&action=&page=&pageSize=` | dziennik `DeskActionLog` eventu, od najnowszych; `pageSize` 10–200 (domyślnie 50). `{ total, page, pageSize, pages, actors[], actions[], items[] { id, createdAt, actor, action, registrationId, registrant, amount, method, kind, via } }` |
| GET | `/admin/instances/:id/desk-requests?status=OPEN\|DONE` | prośby `RegistrationRequest` eventu: `{ counts: { open, done, total }, items[] { id, registrationId, registrant, registrationStatus, roomLabel, participant, kind, note, status, createdBy, createdAt, resolvedBy, resolvedAt } }` |
| PATCH | `/admin/instances/:id/desk-requests/:requestId` | `{ status: 'OPEN' \| 'DONE' }` — tylko JWT admina; dopisuje wpis do dziennika (`REQUEST_DONE` / `REQUEST_REOPEN`, `via: 'panel'`) |

Wszystkie za `JwtAuthGuard` (pomocnik recepcji nie przechodzi). Trasy `/desk/*` bez zmian.

## Diety, dodatki z limitem i bezpieczny zapis konfiguracji (2026-11-26, wyłącznie addytywne)

### Diety
- `Participant.dietary` to nadal tekst: polskie etykiety zaznaczonych diet + wpis ręczny, rozdzielone przecinkami. W bazie nie ma kluczy diet; klucze (`no_meat`, `vegan`, `gluten_free`, `lactose_free`, `nut_free`, `kosher`) są tylko w ustawieniach eventu (`customFields.diets`).
- Dieta `lactose_free` od 26.11.2026 ma etykietę „Bez mleka” (EN “Dairy-free”). Nowe zgłoszenia zapisują „Bez mleka”; starsze mają „Bez laktozy”. Oba zapisy oznaczają tę samą dietę — rozpoznaje je `parseDietary` w `shared/src/diets.ts`. Klient, który liczy diety sam, powinien traktować „Bez laktozy” i „Bez mleka” jako jedno. Danych w bazie nie zmieniano.
- Zestawienie diet dla ośrodka liczy panel z `GET /admin/instances/:id/registrations` (bez nowej trasy).

### Dodatki z limitem
- Konfiguracja: `pricingConfig.addons?: [{ id, name, desc?, limit?, maxPerRegistration?, price?, childUnderAge? }]` (`name` / `desc`: tekst albo mapa językowa). Brak pola = event bez dodatków, wszystko działa jak dotąd.
- `POST /registrations`: opcjonalne `options.addons: { [id]: liczbaSztuk }`. Serwer przyjmuje tylko dodatki skonfigurowane w evencie. Błędy: 400 (ponad maksimum na zgłoszenie, niespełniony warunek wieku), **409** z `{ message, code: "ADDON_SOLD_OUT", addonId, available }`, gdy limit jest wyczerpany — zgłoszenie nie powstaje; `message` jest w języku zgłoszenia i zawiera nazwę dodatku.
- Zapis: `Registration.optionsJson.addons` (id → sztuki) i `optionsJson.addonsAt` (id → chwila zamówienia, ISO). Sztuki zajmują zgłoszenia o statusie innym niż `CANCELLED` i `WAITLIST`.
- `GET /r/:slug/config` — nowe opcjonalne pola: `addonAvailability: { [id]: wolne }` (tylko dodatki z limitem), `addonUsage: { [id]: zajęte }`, `configRev: number`.
- Odpowiedzi ze zgłoszeniem (`options`) zawierają `addons` i `addonsAt`, gdy zgłoszenie ma dodatki. `GET /registrations/manage/:token` dodatkowo `addons: [{ id, name, qty }]` (nazwy w języku zgłoszenia). Recepcja (`/desk/…`): `addons: [{ id, qty, name }]` na karcie zgłoszenia.
- `PATCH /admin/registrations/:id`: opcjonalne `options.addons` (obiekt = nowy wybór, `{}` = usuń) i `options.addonsOverLimit: true` (świadome przekroczenie limitu). **Bez pola `options.addons` zamówione dodatki zostają bez zmian** — klient, który ich nie zna (Personal OS), niczego nie gubi. Dołożenie sztuk ponad limit bez `addonsOverLimit` → 409 `ADDON_SOLD_OUT`.
- Cena dodatku (`price` × sztuki) wchodzi do `PriceResult.options`; przy cenie 0 kwoty się nie zmieniają.

### Zapis konfiguracji eventu: znacznik panelu, numer wersji, historia
- `EventInstance.configRev` (Int, domyślnie 0) rośnie o 1 przy każdym zapisie z `pricingConfig`.
- `PATCH /admin/instances/:id` z polem `pricingConfig` oraz `PUT /admin/instances/:id/pricing` przyjmują opcjonalne `_client: { version: string, configLevel: number, configRev?: number }` (w `PUT …/pricing` pole `_client` jest w ciele obok kluczy cennika i nie jest zapisywane).
- Reguła (`evaluateConfigWrite`, `shared/src/configMerge.ts`):
  - żądanie tokenem **zalogowanego admina panelu** (JWT, realm `admin`), które zmienia cennik, MUSI mieć `_client.configLevel` ≥ `MIN_PANEL_CONFIG_LEVEL` (obecnie 3 — od 12.12.2026, cenniki walut; wcześniej 2); inaczej **409** z komunikatem „Ta karta panelu działa w starej wersji… Odśwież stronę…” i nic nie jest zapisywane;
  - gdy podano `_client.configRev` różne od aktualnego → **409** „Ustawienia tego eventu zostały w międzyczasie zmienione…”;
  - żądanie **tokenem serwisowym** (Personal OS, integracje; realm `service`) nie jest sprawdzane i działa jak dotąd, bez `_client`;
  - `PATCH /admin/instances/:id` bez `pricingConfig` (np. sam `status`, `unlisted`) — bez zmian, bez wymogu.
- Historia: tabela `EventConfigHistory` — stan sprzed każdego zapisu cennika, który coś zmienił (instancja, `pricingConfig`, strona), ostatnie 20 na event.
  | Metoda | Ścieżka | Opis |
  |---|---|---|
  | GET | `/admin/instances/:id/config-history` | `{ configRev, currentSummary, keep, items[] { id, createdAt, actor, source, clientVersion, configRev, summary, pricingConfig, instance, page } }` |
  | POST | `/admin/instances/:id/config-history/:historyId/restore` | body `{ _client }`; tylko JWT admina (token serwisowy → 403). Przywraca `pricingConfig` z wybranej wersji (pozostałe pola bez zmian); obecny stan trafia do historii. `{ ok, configRev }` |
- CORS: do dozwolonych nagłówków dopisano `X-Panel-Version` (na przyszłość; panel przesyła dziś wersję w ciele żądania, bo nowy nagłówek wysłany przed wdrożeniem API blokowałby wszystkie żądania panelu).
- Front: build zapisuje `/version.json` `{ build, builtAt }`; panel porównuje go ze swoim znacznikiem co 3 minuty i przy powrocie do karty.

### Wielowalutowość: stałe cenniki EUR / USD (od 12.12.2026)
- **Model (addytywny):** `pricingConfig.currencies?: { EUR?: CurrencyPricing, USD?: CurrencyPricing }` — same kwoty: `{ perStay?, formationFee?, mealsFee?, overnightMealsFee?, options?: { transport?, bedding? }, rooms?: { [roomId]: cena }, bracketMealsDiscounts?: { [ltAge]: kwota }, addons?: { [addonId]: cena }, tiers?: { [tierId]: { mealsFee?, formationFee?, overnightMealsFee?, rooms? } } }`. `perStay: true` = ceny zakwaterowania i `overnightMealsFee` tej waluty są za CAŁY pobyt (silnik nie mnoży przez `nights`). Pokoje, pojemności, limity, progi wiekowe (%), daty i nazwy poziomów cen, harmonogram wpłat, kody rabatowe (%), diety są wspólne. Brak `currencies` = event jednowalutowy, wszystko jak dotąd. `pricingConfig.currency` = waluta bazowa.
- **Dane do przelewu:** `RegistrationPage.paymentInfo.byCurrency?: { EUR?: { recipient?, account?, swift?, bankName?, bankAddress? }, USD?: {…} }`; pola główne `paymentInfo` = waluta bazowa. Zgłoszenie w walucie obcej nigdy nie dostaje rachunku z innej waluty.
- **Reguła waluty (serwer, `shared/src/currencies.ts` ▸ `registrationCurrency`):** kraj zamieszkania `contact.countryCode`: `PL` → PLN; „Europa” (lista `EUROPE_EUR_COUNTRIES`: UE, EOG, GB z dependencjami, CH, mikropaństwa, Bałkany Zachodnie, UA, MD; bez RU, BY, TR) → EUR; inny kraj → USD. Brak kraju → `locale`: `pl` → PLN, `en` / `it` → EUR, `ko` / `zh` → USD. Waluta bez KOMPLETNEGO cennika w evencie → waluta bazowa eventu.
- `POST /registrations`: walutę wyznacza wyłącznie serwer (klient jej nie podaje), zapisuje w `Registration.currency` i liczy cenę z cennika tej waluty. `RegistrationDto.currency`, `summary.currency` i wszystkie kwoty zgłoszenia (cena, harmonogram, wpłaty, zwroty) są w tej walucie. **Kwoty zgłoszeń mają pole waluty od początku (`RegistrationDto.currency`) — klient MUSI je czytać i nie może sumować `totalPrice` / `paidAmount` zgłoszeń o różnych walutach.**
- `POST /pricing/quote`: opcjonalne `countryCode`, `locale` → serwer liczy z cennika waluty wg tej samej reguły (`PriceResult.currency`). Bez nich — cennik bazowy (jak dotąd).
- `GET /r/:slug/config`: `pricingConfig` zawiera `currencies` (lejek sam wybiera cennik wg kraju gościa) i `paymentInfo.byCurrency`. `GET /registrations/manage/:token`: `pricing` = cennik w walucie zgłoszenia; nowe opcjonalne `transfer` (dane do przelewu tej waluty albo `null`, gdy w walucie obcej brak rachunku) i `transferForeign: boolean`. `GET /registrations/manage/:token/payments` i `GET /admin/registrations/:id/payments`: nowe pole `currency`.
- `PATCH /admin/registrations/:id`: opcjonalne `currency` (`PLN` / `EUR` / `USD`) + `confirmCurrencyChange: true` — zmiana waluty zgłoszenia z przeliczeniem wg cennika tej waluty. Bez `confirmCurrencyChange` → 400; waluta bez kompletnego cennika → 400; zgłoszenie z zaksięgowanymi wpłatami (`PAID` / `REFUNDED`) → **409**. Bez pola `currency` waluta zostaje (Personal OS nie musi nic zmieniać).
- Zapis cennika (`PATCH /admin/instances/:id`, `PUT …/pricing`, przywrócenie z historii), w którym brakuje kompletnego cennika waluty mającej nieanulowane zgłoszenia → **409** (także token serwisowy). Przeliczenie zgłoszenia, którego waluty event już nie ma w cenniku → 409.
- **Sumy per waluta (nowe pola opcjonalne; nic nie usunięto):**
  - `GET /admin/summary`: `revenue` = kwoty zgłoszeń potwierdzonych **w PLN** (dla eventów jednowalutowych PLN — bez zmian), `currency: 'PLN'`; nowe `revenueByCurrency: { PLN?: number, EUR?: number, USD?: number }`.
  - `GET /admin/instances`, `GET /admin/instances/:id` (`EventInstanceDto`): `revenue` = wpłaty w walucie bazowej eventu, `currency` = waluta bazowa eventu (wcześniej zawsze `'PLN'`); nowe `revenueByCurrency` (tylko waluty z wpłatami).
  - `GET /admin/instances/:id/finance`: pola główne = waluta bazowa; nowe `byCurrency[]` — komplet tych samych pól dla każdej waluty ze zgłoszeniami (bazowa pierwsza).
  - `GET /admin/instances/:id/dashboard`: `finance.byCurrency[]`, `finance.byProvider[].currency`, `recent[].currency`; alarm zaległości wypisuje kwoty osobno per waluta.
  - Recepcja `GET /desk/…`: `counters.toPay` / `toPayCount` = waluta bazowa; nowe `counters.toPayByCurrency[] { currency, amount, count }`; `registrations[].money.currency` jak dotąd.
- **Płatności online:** Tpay tylko dla `Registration.currency = PLN` (bez zmian; `POST /registrations/manage/:token/pay` → 403 dla innej waluty). Lista dostawców per waluta: `ONLINE_PROVIDER_CURRENCIES` w `shared/src/onlinePayments.ts` (miejsce na Stripe).
- Ochrona zapisu: `MIN_PANEL_CONFIG_LEVEL = 3` — karta panelu sprzed tej zmiany nie zapisze cennika (409), bo zgubiłaby `currencies`.

### Stripe — płatność kartą w PLN / EUR / USD (od 12.12.2026; wyłącznie addytywne)
Plan i decyzje: `docs/21-plan-wdrozenie-stripe.md`. Stripe jest nieaktywny, dopóki `PAYMENTS_MODE` nie zawiera `stripe`, a zmienne `STRIPE_*` nie są kompletne. `PAYMENTS_MODE=tpay` zachowuje się jak dotąd.
- **ENV:** `PAYMENTS_MODE` to lista po przecinku (`mock` | `tpay` | `stripe` | `tpay,stripe`; `mock` razem z innymi = tylko mock; nieznane słowa pomijane). Nowe: `STRIPE_ENV` (`test` domyślnie | `live`), `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, opcjonalnie `STRIPE_API_VERSION`, `STRIPE_DESCRIPTOR_SUFFIX`.
- **Reguła „kto co widzi”** (`shared/src/onlinePayments.ts` ▸ `onlineProvidersFor(kraj, język, skonfigurowani, waluta)`): Tpay — Polska + PLN (bez zmian); Stripe — każdy gość, waluta zgłoszenia ∈ PLN / EUR / USD. Polska + PLN → `['tpay','stripe']`.
- **Baza (addytywnie):** `OnlinePayment.expiresAt DateTime?`; nowe tabele `PaymentFee` (jeden wiersz = jedna transakcja salda Stripe: prowizja, netto, kurs; `balanceTransactionId @unique`) i `StripeEvent` (deduplikacja zdarzeń; bez treści zdarzenia). `Payment.provider = 'stripe'`, `Payment.externalId = pi_…`, `Payment.raw` może mieć `sessionId`, `currencyMismatch`, `dispute`. `PaymentRefund.source` dostaje wartość `'stripe-webhook'` (zwrot zlecony w panelu Stripe).
  | Metoda | Ścieżka | Zmiana |
  |---|---|---|
  | GET | `/payments/config` | nowe pola: `byCurrency: { PLN: string[], EUR: string[], USD: string[] }`, `minAmount: { tpay?: { PLN }, stripe?: { PLN, EUR, USD } }`; `providers` bez zmian (może zawierać `'stripe'`). W trybie mock wszystko puste. |
  | GET | `/registrations/manage/:token/payments` | `online.providers: ('tpay' / 'stripe')[]`, `online.min: { tpay?, stripe? }`; `online.provider` = pierwszy z listy (jak dotąd); nowe powody `BELOW_PROVIDER_MIN`, `PROVIDER_NOT_AVAILABLE`; `payments[].operator: 'tpay' / 'stripe' / null`; `lastAttempt.provider`. |
  | POST | `/registrations/manage/:token/pay` | opcjonalne `provider: 'tpay' / 'stripe'` (brak → pierwszy dostępny; spoza listy → 403). Odpowiedź dostaje `provider`; `currency` = waluta zgłoszenia. |
  | POST | `/registrations/manage/:token/pay/refresh` | NOWA. Bez ciała. Serwer sam czyta ostatnią otwartą sesję Stripe zgłoszenia i księguje ją tą samą funkcją co webhook. `{ checked, outcome: 'booked' / 'duplicate' / 'pending' / 'expired' / 'ignored' / 'alert' / 'throttled' / 'none' / 'error' }`. Limit: 1 / 10 s i 20 / dobę na zgłoszenie. |
  | POST | `/payments/webhook/stripe` | NOWA. Surowe ciało + nagłówek `Stripe-Signature`. 200 `{"received":true}`; 400 zły podpis; 503 Stripe nieskonfigurowany; 500 błąd po naszej stronie (Stripe ponowi). |
  | GET | `/admin/payments/online-status` | nowe pola: `modes { mock, tpay, stripe }`, `stripe { enabled, env, ready, missing[], keys { secretKey, webhookSecret, apiPublicUrl }, keyKind, keyModeMatches, webhookUrl, apiVersion, events[], testEnvWarning }` — tylko tak / nie i rodzaj klucza z prefiksu. Pola Tpay bez zmian. |
  | POST | `/admin/payments/:paymentId/refund` | obsługuje także wpłatę `provider = 'stripe'` (zwrot w walucie wpłaty). |
  | POST | `/admin/payments/refunds/:refundId/resolve` | nowe `outcome: 'check'` (tylko Stripe): serwer szuka zwrotu na liście zwrotów płatności → `{ ok, checked, found, done?, canMarkFailed?, message, …wpłaty }`. |
  | GET | `/admin/instances/:id/payments-ledger` | NOWA (JWT admina). `{ instanceId, event, generatedAt, totals[] { currency, provider, gross, grossCount, refunds, refundsCount, settlement[] { currency, fee, net }, missing, testCount }, rows[] }` — jeden wiersz = jeden ruch (wpłata, zwrot, spór), wszystkie kanały. |
  | POST | `/admin/payments/:paymentId/refresh-fee` | NOWA (JWT admina). Ponowne doczytanie prowizji wpłaty Stripe. `{ ok, fee { charge, refunds }, …wpłaty }`. |
  | DELETE | `/admin/payments/:paymentId/test` | także wpłata testowa Stripe (znacznik testu na wpłacie ORAZ na próbie); usuwa też wiersze `PaymentFee`. |
  | GET | `/admin/registrations/:id/payments` | wiersze wpłat: nowe `currencyMismatch`, `dispute`, `disputeOpen`, `fee { pending, settlementCurrency, settled, exchangeRate, fee, net, movements, details[] } albo null`; zwroty: `source` może być `'stripe-webhook'`, nowe `operatorStatus`. `refundable` > 0 także dla wpłat Stripe. |
- **„Wpłacono”** (`paidAmount`, `payment.paid`, finanse, status zgłoszenia) wlicza wyłącznie wpłaty w walucie zgłoszenia; wpłata w innej walucie ma `currencyMismatch: true` i jest poza sumą.
- **Personal OS:** bez zmian wymaganych. `RegistrationDto.paidProviders` może zawierać `'stripe'`; `paymentMethod` zgłoszenia zostaje `card` / `ONLINE`.

### „Ekran na żywo” — strona pokazowa na rzutnik (od 12.12.2026; wyłącznie addytywne)
Strona frontu: `https://rejestracja.icpemission.pl/live/<slug>?k=<klucz>[&view=full|compact][&theme=dark|light][&lang=en|pl]`; `?demo=1` = dane przykładowe z przeglądarki (bez zapytań o dane eventu, napis DEMO). Istniejące trasy i kształty odpowiedzi bez zmian; Personal OS nic nie musi zmieniać.
| Metoda | Ścieżka | Kto | Opis |
|---|---|---|---|
| GET | `/live/:slug?k=<klucz>` | publiczna, tylko odczyt | `LivePayload` (`shared/src/liveScreen.ts`): `{ slug, title { pl?, en?, it? }, startsAt, endsAt, location, phase: 'before' / 'open' / 'closed', opensAt, registerUrl, privacy: 'name' / 'country' / 'off', stats { taken, capacity, left, full, registrations, paidRegistrations, countries, recentRegistrations, events[] }, rooms[] { id, name, left, total, soldOut }, pollMs, serverTime }`. `events[]` (najwyżej 20, najnowsze pierwsze): `{ id, type: 'registration' / 'payment', at, people, name, countryCode, paid }` — `name` to „Imię N.” (poziom `name`) albo `null`; przy `off` lista jest pusta. Nigdy: nazwisko, e-mail, telefon, kwoty, diety, wiek, identyfikator zgłoszenia (`id` to skrót HMAC). |
| GET | `/admin/instances/:id/live-screen` | tylko JWT admina (token serwisowy → 403) | `{ enabled, privacy, key, slug, appUrl }` |
| PATCH | `/admin/instances/:id/live-screen` | tylko JWT admina | `{ enabled?: boolean, privacy?: 'name' / 'country' / 'off' }` → jak wyżej. Pierwsze włączenie generuje klucz; wyłączenie go zachowuje. |
| POST | `/admin/instances/:id/live-screen/rotate-key` | tylko JWT admina | nowy klucz (stary link przestaje działać od razu) → jak wyżej |

- **404 bez rozróżnienia:** brak / zły klucz, zły format klucza, nieznany slug i wyłączony ekran dają identyczne `404 { statusCode: 404, message: 'Not found', error: 'Not Found' }`. Klucz porównywany w stałym czasie.
- **Licznik `taken`:** OSOBY (uczestnicy; zgłoszenie bez listy uczestników = 1) w zgłoszeniach o statusie innym niż `CANCELLED` i `WAITLIST` — ta sama definicja co `registeredCount` w `GET /r/:slug` (`EventsService.takenSpots`). `paidRegistrations` = zgłoszenia (z tej samej puli) z co najmniej jedną wpłatą `PAID`. `rooms[]` = typy z limitem wg `roomAvailability` (pokój trzyma każde zgłoszenie poza `CANCELLED`); `total` = limit − rezerwa.
- **`phase`:** `open` = status eventu `OPEN` i minął `registrationOpensAt` (dokładnie warunek `POST /registrations`); `before` = `OPEN` przed startem; `closed` = każdy inny status. `full: true` nie zmienia `phase` — limit miejsc nie blokuje zapisów.
- **Obciążenie:** odpowiedź liczona najwyżej raz na 3 s na event (pamięć procesu; równoczesne żądania dzielą jedno przeliczenie), 2 zapytania do bazy na przeliczenie (instancja + zgłoszenia nieanulowane z wybranymi polami) i do 3 lekkich na rozpoznanie klucza. Limit: 120 zapytań / min i 30 nieudanych / min na adres IP (429); działająca para slug + klucz omija limit przez 10 min. Nagłówki: `Cache-Control: no-store, no-cache, must-revalidate, private, max-age=0`, `X-Robots-Tag: noindex, nofollow`, `Referrer-Policy: no-referrer`.
- **Baza (addytywnie):** nowa tabela `EventLiveScreen { instanceId @id, enabled, key?, privacy, createdAt, updatedAt }`. Celowo NIE pola `EventInstance` — wiersz instancji wraca w całości w publicznym `GET /r/:slug`, w historii konfiguracji i w klonie.

### „Strona wydarzenia” — landing page eventu pod `/r/<slug>` (od 17.12.2026; wyłącznie addytywne)
Strona frontu: `https://rejestracja.icpemission.pl/r/<slug>` pokazuje landing (gdy włączony), `…/r/<slug>#rejestracja` — formularz; `?preview=landing` = podgląd zapisanej wersji dla zalogowanego administratora (także wyłączonej). Istniejące trasy i kształty odpowiedzi bez zmian; Personal OS nic nie musi zmieniać.
| Metoda | Ścieżka | Kto | Opis |
|---|---|---|---|
| GET | `/r/:slug/config` | publiczna | NOWE pole opcjonalne `landing: { rev, version: 1, sections[], seo? }` — obecne TYLKO, gdy landing jest włączony i ma co najmniej jedną widoczną sekcję; zawiera wyłącznie sekcje widoczne, w kolejności wyświetlania. Event bez landingu (albo z wyłączonym): odpowiedź identyczna jak dotąd, bez klucza `landing`. |
| GET | `/admin/instances/:id/landing` | tylko JWT admina (token serwisowy → 403) | `{ enabled, rev, config: LandingConfig, updatedAt, updatedBy, slug }` — pełna konfiguracja, z ukrytymi sekcjami; brak wiersza = `enabled: false, rev: 0, config.sections: []`. |
| PUT | `/admin/instances/:id/landing` | tylko JWT admina | body `{ rev: number, enabled?: boolean, config?: LandingConfig }` → jak GET + `problems: string[]` (co pominięto przy normalizacji). `rev` OBOWIĄZKOWE i równe wersji w bazie (0 = pierwszy zapis); inne → **409** „Strona wydarzenia została w międzyczasie zmieniona… NIC nie zostało zapisane”. Zapis warunkowy po `rev` (dwa równoczesne zapisy: drugi 409). 400: brak / zły `rev`, `enabled` nie-boolean, włączenie bez widocznej sekcji, treść > 400 kB. 404: nieznany event. |

- **`LandingConfig`** (`shared/src/landing.ts`): `{ version: 1, sections: LandingSection[], seo?: { title?, description?, image?, lang? } }`. `LandingSection`: `{ id, type, visible, … }`, `type` ∈ `hero` / `about` / `speakers` / `venue` / `pricing` / `family` / `travel` / `schedule` / `faq` / `note` / `contact` / `cta`. Teksty to mapy językowe `{ pl?, en?, it?, ko?, zh? }` (zapas przy wyświetlaniu: język → `en` → `pl`). Pola dozwolone per typ: `LANDING_FIELDS`; serwer wycina wszystko inne (`normalizeLandingConfig`): nieznane typy i pola, języki spoza piątki, adresy zdjęć inne niż ścieżka `/…` albo `https://…`, link mapy inny niż `https://`, błędny e-mail.
- **Sekcje „z systemu”** (`pricing`, `schedule`, `speakers`) nie przechowują cen, rat ani osób z eventu: front liczy je z `pricingConfig` tej samej odpowiedzi (`landingPriceTable`, `landingSchedule` → `computePrice`, `pricingFor`, `pricingAt`, `priceLevels`, `planLabel`), z `roomAvailability` i z `customFields.specialGuests`. `speakers.people` to lista zapasowa używana tylko, gdy event nie ma gości specjalnych.
- **Baza (addytywnie):** nowa tabela `EventLanding { instanceId @id, enabled, config Json, rev Int, updatedBy?, createdAt, updatedAt }`. Celowo NIE pole `EventInstance` / `RegistrationPage` / `pricingConfig`: tamte wiersze wracają w całości w publicznym `GET /r/:slug`, trafiają do historii konfiguracji i klonu, a `POST /admin/series/:id/page` nadpisuje `customFields` bez ochrony wersji. Klon eventu NIE kopiuje landingu (eksport / import JSON w panelu).
- **Plik eksportu / importu (panel):** `{ kind: 'icpe-landing', version: 1, slug?, exportedAt?, landing: LandingConfig }`.

### „Podgląd linku” wydarzenia w komunikatorach (od 17.12.2026; wyłącznie addytywne)
Roboty WhatsAppa, Messengera, iMessage, Facebooka, Telegrama, LinkedIna i X nie uruchamiają JavaScriptu. Build frontu (`app/vite.linkPreviews.ts`, hak po `vite build`) czyta PUBLICZNE API — `GET /events` (otwarte, nieukryte, bez „na zaproszenie”), potem `GET /r/:slug/config` — i zapisuje pliki statyczne; hosting serwuje istniejący plik przed regułą SPA. Żadna istniejąca trasa ani kształt odpowiedzi się nie zmienia; Personal OS nic nie musi zmieniać.

| Plik frontu | Zawartość |
|---|---|
| `/r/<slug>/index.html` | kopia `index.html` ze znacznikami eventu: `<title>`, `description`, `canonical`, `og:type / site_name / url / title / description / locale / locale:alternate / image (+ secure_url, type, width, height, alt)`, `twitter:card / title / description / image`. Tylko eventy `OPEN`, nieukryte, typu innego niż `STANDALONE` / `INVITE`, ze slugiem `[A-Za-z0-9_-]`. |
| `/index.html` | znaczniki ogólne („ICPE Mission — Rejestracja”, `/og-default.jpg`), bez `og:url` i `canonical` (plik obsługuje wszystkie pozostałe adresy). |
| `/link-previews.json` | `{ kind: 'icpe-link-previews', generatedAt, source: 'api' / 'last-known' / 'none', previews: LinkPreview[] }` — dane publiczne; kolejny build używa go jako zapasu, gdy API nie odpowiada. |
| `/sitemap.xml`, `/robots.txt` | strona główna + publiczne eventy; `robots.txt` nie blokuje `/r/…`. |

| Metoda | Trasa | Autoryzacja | Opis |
|---|---|---|---|
| GET | `/admin/link-preview/status` | tylko JWT admina (token serwisowy → 403) | `{ configured, pending, lastRequestedAt, lastStatus, lastError, lastReason }` — czy ustawiono `FRONTEND_DEPLOY_HOOK_URL` i wynik ostatniego wywołania (od startu procesu). Adres hooka nigdy nie jest zwracany ani logowany. |
| POST | `/admin/link-preview/refresh` | tylko JWT admina | wywołuje Deploy Hook frontu od razu → `{ outcome: 'scheduled' / 'not-configured', …status }` (200). |
| PUT | `/admin/instances/:id/landing` | bez zmian | odpowiedź ma NOWE pole `linkPreview: 'unchanged' / 'scheduled' / 'not-configured'` — czy po zapisie zaplanowano przebudowę frontu (tylko gdy zmieniły się dane, od których zależy podgląd: `seo`, nagłówek, włączenie strony; seria zapisów w 20 s = jedno wywołanie). |

- **`LandingConfig.seo`**: nowe pole opcjonalne `lang` (`pl` / `en` / `it` / `ko` / `zh`) — język podglądu linku; brak albo język niewłączony w evencie = pierwszy język eventu. Starsze API wycina to pole przy zapisie (podgląd zostaje w pierwszym języku).
- **Reguły treści** (`shared/src/linkPreview.ts`): tytuł = `seo.title` → tytuł nagłówka → tytuł eventu; opis = „data · miejsce. tekst” (tekst = `seo.description` → hasło nagłówka → wstęp „O wydarzeniu” → opis eventu; do 160 znaków; data w czasie polskim); obraz = pierwszy ISTNIEJĄCY z: `seo.image` (gdy inny plik niż zdjęcie nagłówka) → `/events/<slug>/og.jpg` → zdjęcie nagłówka → `theme.heroImageUrl` → `/og-default.jpg`.
- **Zmienne:** `FRONTEND_DEPLOY_HOOK_URL` na `icpe-api` (tajna, `sync: false`; pusta = bez automatycznej przebudowy). Build frontu (opcjonalne): `VITE_API_URL` / `LINK_PREVIEW_API_URL` (domyślnie `https://icpe-api.onrender.com`), `LINK_PREVIEW_SITE_URL` (domyślnie `https://rejestracja.icpemission.pl`), `LINK_PREVIEWS=off`.
- **Limit ciała JSON API:** podniesiony ze 100 kB do 1 MB (`main.ts`, `useBodyParser('json', { limit: '1mb' })`; `rawBody` dla webhooków zachowane).

### „Deklaracje udziału” w wydarzeniu towarzyszącym, np. ewangelizacja po rekolekcjach (od 18.12.2026; wyłącznie addytywne)
Opcjonalne pole wyboru przy każdym uczestniku („Chcę wziąć udział w akcji ewangelizacyjnej po rekolekcjach (27–29.08)”). Niezobowiązująca deklaracja zainteresowania: NIE wpływa na cenę, limity miejsc, pokoje, dodatki ani harmonogram wpłat. Event bez włączonej deklaracji: wszystkie odpowiedzi poniżej są identyczne jak przed zmianą (żadnych nowych kluczy).
- **Konfiguracja per event** — tabela `EventDeclarations { instanceId @id, config Json, rev, updatedBy }`; `config` = `{ version: 1, items: [{ id, enabled, label: { pl, en, it, ko, zh }, description?: {…}, changeUntil?: 'RRRR-MM-DD' }] }` (lista 0..5; `shared/src/declarations.ts`). `changeUntil` = ostatni dzień (czas polski, włącznie), w którym gość sam zmienia deklarację.
  - `GET /admin/instances/:id/declarations` (JWT admina albo token serwisowy) → `{ rev, config, updatedAt, updatedBy }`.
  - `PUT /admin/instances/:id/declarations` (TYLKO JWT admina; token serwisowy → 403) body `{ rev, config }` → jak GET + `problems[]`; `rev` inne niż w bazie → 409, brak `rev` / `config` → 400.
- **Publicznie** — `GET /r/:slug/config` dostaje pole `declarations: DeclarationDef[]` (tylko WŁĄCZONE deklaracje: etykiety, opisy, termin) i tylko wtedy, gdy event ma włączoną deklarację. Nigdy dane osób. `GET /r/:slug`, `GET /events`, `GET /live/:slug`, API ICPE Go — bez zmian.
- **Zapis per uczestnik** — `Participant.declarations Json?` = `{ [id deklaracji]: { on: boolean, at: ISO, by: 'guest' | 'admin' } }`; brak wpisu = brak deklaracji. Czas i źródło zmieniają się tylko przy zmianie stanu.
  - `POST /registrations`: `participants[].declarations?: { [id]: boolean }` — przyjmowane tylko dla deklaracji włączonych i przed terminem; inne identyfikatory i wartości nie-logiczne są ignorowane. Pole opcjonalne.
  - `PATCH /admin/registrations/:id`: `participants[].declarations?: { [id]: boolean }` — zmiana przez admina (także po terminie i dla deklaracji wyłączonej), wpis dostaje `by: 'admin'`. **Brak pola = deklaracje bez zmian** (Personal OS nie musi go znać): serwer przenosi dotychczasowe wpisy na odtwarzanych uczestników (ta sama pozycja i nazwisko → to samo imię i nazwisko → ta sama pozycja przy niezmienionej liczbie osób).
  - `GET /admin/instances/:id/registrations`, odpowiedź `PATCH /admin/registrations/:id`, `…/status`, `…/mark-paid` itd.: `participants[].declarations?: { [id]: { on, at, by } }` — pole tylko, gdy uczestnik ma jakiś wpis.
- **Strona zgłoszenia gościa** — `GET /registrations/manage/:token` dostaje pole `declarations: { items: [{ id, label, description?, changeUntil, lock }], people: [{ participantId, name, child, values: { [id]: boolean } }] }` tylko, gdy event ma włączoną deklarację (także dla zgłoszeń sprzed włączenia i opłaconych). `lock`: `null` | `'DEADLINE'` | `'CANCELLED'` | `'DISABLED'`.
  - `PUT /registrations/manage/:token/declarations` body `{ changes: [{ participantId, id, on }] }` → nowe `declarations` (kształt jak wyżej). 403: zgłoszenie anulowane, deklaracja wyłączona / nieznana, po terminie; 400: zła postać, osoba spoza zgłoszenia; 404: zły token. Jedna zła pozycja = nic nie zostaje zapisane. Bez maila. Stan idzie wyłącznie w ciele żądania.
- **Recepcja** — `GET /desk/…`: `people[].declared?: string[]` (polskie etykiety deklaracji z „tak”; tylko odczyt, pole tylko gdy niepuste).
- **Mail potwierdzający** — gdy event ma włączoną deklarację: wiersz „Deklaracja udziału — <etykieta>: <imiona>.” + zdanie z linkiem do strony zgłoszenia; gdy nikt nie zaznaczył — zdanie, że można to zrobić później. Zmiana deklaracji nie wysyła maila.
- **Prywatność** — deklaracja może ujawniać przekonania religijne: nie trafia do PostHoga (żadnych nowych zdarzeń analityki), na „Ekran na żywo”, na landing ani do adresów URL; w logach serwera tylko identyfikatory i liczba zmian.

### „Poprawki tłumaczeń od tłumaczy” — strona tłumacza, tury, eksport (od 18.12.2026; wyłącznie addytywne)
Tłumacz (bez logowania, tajny klucz w adresie `/tlumaczenia/<klucz>`) proponuje poprawki FRAZ SYSTEMOWYCH w swoim języku. Propozycje NIE zmieniają tekstów systemu — wdraża je asystent przez zmianę plików repo (`deploy/apply-translation-fixes.mjs`). Istniejące trasy i odpowiedzi bez zmian. Logika: `shared/src/translations.ts`; katalog fraz: `deploy/translation-catalog.cjs` (id: `locale:<klucz>`, `mail:<typ>:<nr>`, `shared:<plik>:<nr>`).

| Metoda | Ścieżka | Dostęp | Co robi |
|---|---|---|---|
| GET | `/translations/t/:key` | publiczny, klucz zaproszenia (32 znaki base64url) | `{ invite: { lang, name, locked, lockedAt }, catalog: { hash }, limits, groups, items: [{ id, kind, group, label, en, pl, cur, staff?, readonly?, occ?, attention? }], rows: { [id]: { proposal, comment, reviewed, base, status, round, rejectReason? } }, generalNote, rounds }`. Zły / brak / wyłączony klucz → 404 (ta sama treść); 429 przy limicie; 503 `NO_CATALOG`. |
| GET | `/translations/t/:key/others` | jw. | `{ langs, values: { [id]: { it?, ko?, zh? } } }` — pozostałe języki. |
| PUT | `/translations/t/:key/items` | jw. | body `{ phraseId, proposal?, comment?, reviewed?, base?, clear? }` → `{ ok, row }` (autozapis szkicu; `clear` albo wszystko puste = usunięcie). 400 `VARS` (+ `missing`, `extra`, `expected`) / `TOO_LONG` / `COMMENT_TOO_LONG` / `READONLY` / `NO_LANG`; 409 `PHRASE_CHANGED` (+ `current`) gdy `base` ≠ wartość w katalogu; 409 `LOCKED` po „Gotowe”. |
| PUT | `/translations/t/:key/note` | jw. | body `{ text }` — szkic uwagi ogólnej (do 4000 znaków). |
| POST | `/translations/t/:key/submit` | jw. | „Gotowe”: nowa tura → `{ ok, round: { no, fixes, comments, generalNote }, staleLeft, mail }`; mail `TRANSLATION_ROUND_READY` do `MAIL_REPLY_TO`. 400 `NOTHING`, 409 `LOCKED`. |
| POST | `/translations/t/:key/reopen` | jw. | odblokowuje stronę (kolejna tura). |
| GET | `/translations/export/:roundId?k=<klucz odczytu>` | publiczny, klucz odczytu tury (tylko odczyt; 14 dni albo do wdrożenia tury) | `{ format: "icpe-translation-fixes", wersja: 1, tura: { id, nr, jezyk, autor, zgloszona, status }, katalog, poprawki: [{ id, jezyk, bylo, ma_byc (null = sam komentarz), komentarz, autor, status, konflikt?, klucz? / plik?, wiersz?, wystapien? }], uwagi_ogolne: [], pominiete: [{ id, status, powod }] }`. Zły klucz / nieznana tura → 404; po terminie / tura wdrożona → 410. |
| GET | `/admin/translations` | tylko JWT admina (token serwisowy → 403) | `{ waiting, invites: [{ id, key, path, lang, name, email, enabled, locked, lastActiveAt, attention, progress: { total, reviewed, fixes, comments }, drafts, rounds }], rounds: [{ id, no, lang, status, fixes, comments, hasNote, author, submittedAt, deployedAt, readKeyExpiresAt, exportPath }], pendingLocale: [{ id, lang }], catalog: { hash, source, total, locale, mail, shared, unparsed }, appUrl }`; przy okazji odświeża automatyczne statusy. |
| GET | `/admin/translations/badge` | jw. | `{ waiting }`. |
| POST | `/admin/translations/sync` | jw. | body `{ values: [{ id: "locale:…", lang, value }] }` (wartości z wdrożonego frontu) → `{ deployed, stale, rounds }`. |
| POST | `/admin/translations/invites` | jw. | body `{ lang, name, email? }` → zaproszenie (jak w liście). Mail do tłumacza NIE jest wysyłany. |
| PATCH | `/admin/translations/invites/:id` | jw. | body `{ enabled?, name?, email?, attention?: [{ id, note }] }`. |
| POST | `/admin/translations/invites/:id/rotate-key` | jw. | `{ ok, key, path }` — stary link przestaje działać. |
| GET | `/admin/translations/rounds/:id` | jw. | `{ round, rows: [{ id, phraseId, lang, base, proposal, comment, status, rejectReason, current, en, pl, context, missing, conflict, others }], export, command, exportFileName }`. |
| POST | `/admin/translations/rounds/:id/read-key` | jw. | `{ exportPath, readKeyExpiresAt, command }` — ważny klucz odczytu albo nowy na 14 dni. |
| POST | `/admin/translations/rounds/:id/mark-deployed` | jw. | ręczne zamknięcie tury. |
| POST | `/admin/translations/proposals/:id/reject` | jw. | body `{ reason }` albo `{ undo: true }`. |

- **Tabele (nowe):** `TranslatorInvite`, `TranslationProposal` (statusy `DRAFT` / `SUBMITTED` / `DEPLOYED` / `REJECTED` / `STALE`), `TranslationRound` (`WAITING` / `DEPLOYED`).
- **Limity:** propozycja 2000 znaków, komentarz 1000, uwaga ogólna 4000; 240 zapytań i 30 nieudanych prób na IP na minutę, 120 zapisów na klucz na minutę.
- **Prywatność:** strona tłumacza nie pokazuje żadnych danych gości; poza analityką; klucze nie trafiają do logów.

### Pakiet językowy: kody błędów, język zaproszeń, adresy dokumentów (od 18.12.2026; wyłącznie addytywne)

**Pole `code` w błędach pokazywanych gościowi.** Odpowiedzi błędów zachowują dotychczasowe pola (`statusCode`, `message` po polsku, `error`) i dostają DODATKOWO `code` oraz — gdy komunikat ma zmienne — `params`. Integracje czytające `message` (Personal OS, ICPE Go) nie wymagają zmian. Front tłumaczy znane kody kluczem locale `apierr.<KOD>`; nieznany kod → `message`. Lista (`shared/src/apiErrors.ts`):

| Kod | HTTP | Gdzie | `params` |
|---|---|---|---|
| `REGISTRATION_CLOSED`, `REGISTRATION_NOT_OPEN`, `INVITE_ONLY` | 403 | `POST /registrations` | — |
| `ROOM_OVER_CAPACITY` | 400 | `POST /registrations`, zmiana noclegu | `name`, `cap` |
| `ROOM_REQUIRED`, `LEADER_DEPOSIT_UNAVAILABLE`, `LEADER_DEPOSIT_MEMBERS_ONLY` | 400 | `POST /registrations` | — |
| `ACCOMMODATION_LOCKED` | 403 | zmiana noclegu tokenem | — |
| `PAY_NOT_CONFIGURED` (503), `PAY_NOTHING_TO_PAY` (400), `PAY_EVENT_DISABLED`, `PAY_CURRENCY`, `PAY_NOT_ELIGIBLE`, `PAY_CANCELLED`, `PAY_BELOW_PROVIDER_MIN`, `PAY_PROVIDER_NOT_AVAILABLE` (403) | — | start płatności online | `currency` (tylko `PAY_CURRENCY`) |
| `PAY_AMOUNT_INVALID`, `PAY_AMOUNT_BELOW_MIN`, `PAY_AMOUNT_ABOVE_MAX` | 400 | start płatności online | `min`, `max` (kwoty sformatowane) |
| `PAY_NO_EMAIL` (400), `PAY_TOO_MANY_ATTEMPTS` (429), `PAY_START_FAILED`, `PAY_CARD_START_FAILED` (502), `PAY_CARD_UNAVAILABLE` (503) | — | start płatności online | — |

Wcześniejsze kody bez zmian: `ROOM_SOLD_OUT`, `ADDON_SOLD_OUT` (409; komunikat już w języku gościa).

**Język zaproszeń.** `Invitation.locale` (nowe pole, `null` = domyślny język wydarzenia: polski, gdy event ma `pl`, inaczej pierwszy język eventu). `POST /guest-invites/:token` przyjmuje opcjonalne `locale` (język strony zapraszającego). Trasy panelu z personalizacją maila (`mailSalutation`, `mailNote`, `mailSubject`, `mailFormal`) przyjmują też `mailLocale` (`pl` / `en` / `it` / `ko` / `zh` / `null`); lista zaproszeń zwraca `mailLocale`. Maile `INVITATION`, `GUEST_INVITATION`, `INVITE_PRECONFIRMED`, `INVITE_CONFIRMED`, `GUEST_INVITE_LINK` wychodzą w 5 językach; link w mailu dostaje `?lang=<język>`, gdy język jest zapisany przy zaproszeniu (dla `GUEST_INVITE_LINK`: gdy język zgłoszenia ≠ pl). Maile gościa mają też wersję włoską (`locale: 'it'` → włoski, dotąd angielski).

**Adresy dokumentów prawnych.** `SiteSettings.legalLinks` (JSON `{ privacy: { pl?, en?, it?, ko?, zh? }, terms: { … } }`, tylko `https://`).

| Metoda | Ścieżka | Kto | Uwagi |
|---|---|---|---|
| GET | `/legal-links` | publiczne | zawsze 200; brak adresów → `{ privacy: {}, terms: {} }`; `Cache-Control: public, max-age=60`. |
| GET | `/admin/legal-links` | JWT admina | `{ links }`. |
| PUT | `/admin/legal-links` | JWT admina (token serwisowy → 403) | body `{ links }`; odpowiedź `{ links, notes }` (odrzucone adresy opisane po polsku). |

### Twardy limit miejsc i „Lista oczekujących (komplet miejsc)” (od 18.12.2026; wyłącznie addytywne)
Nie mylić z listą zainteresowanych przed otwarciem zapisów (`POST /registrations/waitlist`, tabela `WaitlistEntry`) ani ze statusem zgłoszenia `WAITLIST` (lista rezerwowa). Logika wspólna: `shared/src/capacity.ts`; serwer: `api/src/spots/`.

- **Ustawienie:** `EventInstance.hardCapacity` (bool, domyślnie `false`) + `waitlistInviteHours` (int, domyślnie 72; zakres 1–720). `PATCH /admin/instances/:id` przyjmuje opcjonalne `hardCapacity`, `waitlistInviteHours` (brak pola = bez zmian). Przy `false` albo bez `capacity` wszystko działa jak dotąd — `capacity` jest tylko licznikiem.
- **Definicja limitu:** zajęte = OSOBY (uczestnicy, min. 1 na zgłoszenie) w zgłoszeniach o statusie innym niż `CANCELLED` i `WAITLIST` (to samo co `registeredCount`). Zgłoszenie nieopłacone trzyma miejsce; nic nie wygasa samo. Do limitu liczą się też rezerwacje ważnych zaproszeń z listy (liczba osób wpisu, do `inviteExpiresAt`). Wolne = `capacity − zajęte − zarezerwowane` (nie mniej niż 0).
- **Odpowiedzi publiczne:** `GET /r/:slug` → `instance.hardCapacity`, `instance.waitlistInviteHours` oraz (tylko przy twardym limicie) `instance.spotsReserved` — sama liczba. `GET /r/:slug/config` → `hardCapacity`, `waitlistInviteHours`. `GET /live/:slug` → `stats.hard`, `stats.reserved`, `stats.waitlist` (liczba wpisów albo `null`); `stats.left` i `stats.full` uwzględniają rezerwacje. Żadna publiczna odpowiedź nie zawiera danych osób z listy.
- **`POST /registrations` przy twardym limicie:** zgłoszenie musi zmieścić się w całości. Inaczej **409** `{ code: "EVENT_FULL", available, requested, waitlist: true, message }` (`available` = 0 → komplet; > 0 → grupa większa niż liczba wolnych miejsc). Nic nie jest zapisywane. Nowe opcjonalne pole `waitlistToken` (osobisty link z zaproszenia): przy ważnym zaproszeniu gość mieści się co najmniej do liczby osób swojego wpisu; nieważny / wygasły token = zwykłe zgłoszenie. Sprawdzenie i zapis w jednej transakcji z blokadą eventu (ta sama `pg_advisory_xact_lock` co pokoje i dodatki; kolejność: miejsca → pokoje → dodatki → zapis).
- **Lista — publicznie:** `POST /spot-waitlist` `{ instanceId, firstName, lastName, email, countryCode, adults, children, phone?, note?, locale, consent: true }` → `{ ok: true }` (bez numeru na liście i bez tokenu). 400 przy błędnych danych / wyłączonym twardym limicie; **409** `{ code: "SPOTS_AVAILABLE", available }`, gdy grupa mieści się w wolnych miejscach. `GET /spot-waitlist/:token` → własny wpis (`state`: `waiting | invited | expired | registered | left | removed`, `inviteExpiresAt` tylko przy `invited`). `POST /spot-waitlist/:token/leave` → wypisanie (idempotentne).
- **Lista — panel:** `GET /admin/instances/:id/spot-waitlist` → `{ hardCapacity, inviteHours, capacity: { capacity, taken, reserved, free, over, full, label }, counts: { waiting, waitingPeople, invited, reservedSpots }, entries[] }`. `POST /admin/instances/:id/spot-waitlist` (dopisanie osoby), `POST /admin/spot-waitlist/:entryId/invite` `{ force? }` (bez `force`, gdy rezerwacja przekroczyłaby limit: 200 `{ ok: false, needsConfirm: true, overBy, warning }`), `.../revoke`, `.../remove`.
- **Admin ponad limit — zawsze jawnie:** `POST /admin/registrations/:id/restore` (ostrzeżenie „to przekroczy limit o N”, `force: true`); `PATCH /admin/registrations/:id` zwiększające liczbę osób → 409 `EVENT_FULL` z `overBy`, przechodzi z `overCapacity: true`; `PATCH /admin/registrations/:id/status` z nieaktywnego (`CANCELLED` / `WAITLIST`) na aktywny → 409 `EVENT_FULL` z `overBy`, przechodzi z `overCapacity: true`.
- **Token serwisowy (Personal OS):** te same reguły co panel — bez flagi `overCapacity: true` dostaje 409 `EVENT_FULL`, więc dotychczasowe wywołania nie przekroczą twardego limitu po cichu (przy limicie miękkim nic się nie zmienia). Może CZYTAĆ listę (`GET …/spot-waitlist`, bez osobistych linków gości); dopisywanie, zapraszanie, cofanie i usuwanie wymagają zalogowanego administratora (403 dla tokenu serwisowego). `GET /admin/instances` / `:id` zwracają dodatkowo `hardCapacity`.
- **ICPE Go (`GET /icpe-go/events`):** bez zmian w kształcie. `capacity` liczone jak dotąd z zajętych miejsc — NIE uwzględnia rezerwacji zaproszeń ani flagi twardego limitu (aplikacja może pokazać wolne miejsca, których zapis publiczny już nie przyjmie).
- **Maile:** `SPOT_WAITLIST_JOINED`, `SPOT_WAITLIST_INVITE` (pl / en / it / ko / zh). Wpis na liście nie ma kwoty; zgłoszenie z zaproszenia dostaje cenę z dnia rejestracji przez link.

### Okno pierwszeństwa listy oczekujących (od 18.12.2026; wyłącznie addytywne)
Dotyczy tylko eventów z twardym limitem miejsc. Logika: `priorityWindow`, `priorityOnRelease`, `priorityRecipients` w `shared/src/capacity.ts`; serwer: `api/src/spots/capacity-guard.ts` (`openPriorityAfterRelease`, `withSpotRelease`), `api/src/spots/priority-notice.ts`.

- **Ustawienia:** `EventInstance.waitlistPriority` (bool, domyślnie `true`) + `waitlistPriorityHours` (int, domyślnie 12; zakres 1–168). `PATCH /admin/instances/:id` przyjmuje opcjonalne `waitlistPriority`, `waitlistPriorityHours` (brak pola = bez zmian); `GET /r/:slug/config` zwraca oba. Stan okna: `waitlistPriorityStartedAt`, `waitlistPriorityUntil` (koniec wynika z samego czasu — bez crona); wpis listy: `priorityNotifiedAt`.
- **Okno czynne** = twardy limit ORAZ `waitlistPriorityUntil` w przyszłości ORAZ są wolne miejsca ORAZ ktoś czeka na liście. Rezerwacje zaproszeń imiennych nie wchodzą do puli. Brak wolnych miejsc albo czekających → okno przestaje działać samo.
- **Start:** w tej samej transakcji (blokada eventu) co operacja, po której liczba wolnych miejsc WZROSŁA, gdy opcja jest włączona, zapisy są otwarte (`status = OPEN`) i ktoś czeka: `PATCH /admin/registrations/:id/status` na `CANCELLED` / `WAITLIST`, `PATCH /admin/registrations/:id` zmniejszające liczbę osób, anulowanie zgłoszenia przez listę gości (cofnięte zaproszenie), `POST /admin/spot-waitlist/:entryId/revoke` / `remove`, `POST /spot-waitlist/:token/leave` (wpis z ważnym zaproszeniem), `PATCH /admin/instances/:id` podnoszące `capacity` (osobna transakcja zaraz po zapisie ustawień). Nowe okno = `teraz + waitlistPriorityHours`; zwolnienie w trakcie czynnego okna nie zmienia terminu. Wygaśnięcie zaproszenia imiennego NIE uruchamia okna (brak crona).
- **`POST /registrations` w trakcie okna:** bez `waitlistToken` wpisu czekającego na liście → **409** `EVENT_FULL` z `available: 0` (jak komplet). Z `waitlistToken` wpisu czekającego (`waiting` / `expired`) → zgłoszenie mieści się do liczby wolnych miejsc; grupa większa → 409 `EVENT_FULL` z `available` = pula i `listPriority: true` (wpis zostaje na liście). Po zapisie wpis przechodzi na `REGISTERED`. Kto pierwszy, ten lepszy — kolejność zgłoszeń, nie pozycja na liście. Cena z dnia rejestracji.
- **Odpowiedzi publiczne w trakcie okna:** `GET /r/:slug` → `instance.spotsReserved` zawiera też wolne miejsca trzymane dla listy (publicznie wolne = 0); `GET /live/:slug` → `stats.reserved` analogicznie, `stats.left = 0`, `stats.full = true`. Bez nowych pól, bez terminu okna, bez danych osób. `POST /spot-waitlist` jest w trakcie okna zawsze możliwy (nie zwraca `SPOTS_AVAILABLE`).
- **`GET /spot-waitlist/:token`** → dodatkowo `priority: { free, until } | null` (tylko dla wpisu czekającego w trakcie okna).
- **Panel:** `GET /admin/instances/:id/spot-waitlist` → dodatkowo `priority: { enabled, hours, active, startedAt, until, free, notified, label, canStart }` oraz `entries[].priorityNotified`. `POST /admin/instances/:id/spot-waitlist/priority/start` → `{ ok, until, notified }` (ręczne nowe okno + mail do wszystkich czekających; 400, gdy brak wolnych miejsc albo nikt nie czeka; działa też przy wyłączonej opcji). `POST /admin/instances/:id/spot-waitlist/priority/end` → `{ ok, ended }` (miejsca od razu publiczne). Oba tylko dla zalogowanego administratora (403 dla tokenu serwisowego). Dashboard: `people.spotWaitlist.priorityLabel`, `priorityUntil`; alarm `spot_waitlist_priority` (info) zamiast `spot_waitlist_free` w trakcie okna.
- **Admin i token serwisowy:** okno niczego im nie blokuje — reguły `overCapacity` / `force` liczą się jak dotąd z miejsc zajętych i zarezerwowanych imiennie.
- **Mail:** `SPOT_WAITLIST_PRIORITY` (pl / en / it / ko / zh, w języku wpisu) — po zatwierdzeniu transakcji, sekwencyjnie; błąd jednego maila nie przerywa pozostałych i nie cofa operacji (`mailStatus` wpisu = `FAILED`). `SPOT_WAITLIST_JOINED` w trakcie okna ma dopisek o wolnych miejscach.
- **Limit miękki, brak limitu albo `waitlistPriority = false`:** zachowanie identyczne jak przed zmianą (te same zapisy, transakcje i blokady).
- **ICPE Go (`GET /icpe-go/events`):** bez zmian — nie uwzględnia okna (jak dotąd nie uwzględnia rezerwacji).
