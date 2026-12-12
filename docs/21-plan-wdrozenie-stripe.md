# 21 — Plan wdrożenia Stripe (karta, PLN / EUR / USD)

> **Stan na 12.12.2026 (po implementacji):** etapy S1–S8 są WDROŻONE W KODZIE (bez wywołań Stripe — sprawdzone na atrapie bazy i podstawionym `fetch`); S0, S9, S10 czekają na właściciela. Opis, odstępstwa i lista „do potwierdzenia w sandboxie”: `session_notes.md`, wpis „12.12.2026 — Stripe”. Najważniejsze odstępstwo: lista metod idzie parametrem `allowed_payment_method_types[0]=card` (w wersji API `2026-11-18.endive` strona referencyjna nie wymienia już `payment_method_types` wśród parametrów tworzenia sesji).

> Status: PLAN, nic nie jest zaimplementowane. Zlecony przez Jacka 12.12.2026, przygotowany przez agenta po lekturze kodu (stan repo z 12.12.2026, ostatni commit `e4fae73`) i dokumentacji Stripe (docs.stripe.com, strony pobrane 10–12.12.2026). Implementację robi osobny agent PO zakończeniu wielowalutowości (cenniki EUR / USD, `pricingConfig.currencies`, `Registration.currency`).
> Oznaczenia: **[DOK]** fakt z dokumentacji Stripe (adres strony w nawiasie albo w sekcji 1 „Źródła”), **[KOD]** fakt z kodu repo, **[ZAŁ]** założenie lub rekomendacja. Rzeczy, których nie udało się potwierdzić w dokumentacji, są zebrane w sekcji 11.
> Fakty **[KOD]** opisują stan z commita `e4fae73` (bez wielowalutowości). W trakcie pisania planu agent wielowalutowości zaczął zmieniać pliki robocze (m.in. `shared/src/onlinePayments.ts`, `payment-plan.service.ts`; niezacommitowane) — implementujący Stripe MUSI zacząć od ponownego przeczytania tych plików i `session_notes.md`. Wszystko, co zależy od wielowalutowości, jest opisane jako wymaganie wobec tamtej pracy (sekcja 9).
> Żadnych kluczy w tym pliku. Przykłady używają atrap (`sk_test_PRZYKLAD`, `whsec_PRZYKLAD`).

## 0. Decyzje Jacka (12.12.2026) — wiążące

1. Karta przez Stripe dla WSZYSTKICH gości, w walucie zgłoszenia: PLN (Polska), EUR (pozostała Europa), USD (reszta świata). Walutę wyznacza kraj zamieszkania; cenniki EUR / USD są stałe.
2. Polacy mają obok siebie Tpay (BLIK, szybki przelew; tylko PLN) i kartę przez Stripe. Zwykły przelew zostaje.
3. Prowizje pokrywa organizator; gościowi nic nie doliczamy.
4. Kwota jak przy Tpay: dowolna, nie mniejsza niż wymagana teraz i nie większa niż pozostała; liczy ją serwer. Darowizna jest częścią kwoty.
5. Zwroty z panelu admina (pełne i częściowe) tak jak dla Tpay.
6. Raporty: wpłaty i zwroty Stripe w „Płatnościach”; prowizja i netto przy każdej wpłacie oraz łącznie na event per waluta; CSV dla księgowości (wpłaty, zwroty, prowizje, waluty, kursy). Wypłat (payouts) NIE robimy.
7. Klucze wpisuje wyłącznie właściciel w panelu Render. Agent ani asystent nigdy ich nie widzą.
8. Bez nowych zależności npm: `fetch` + `node:crypto`, tak jak Tpay.

## 1. Jak działa Stripe Checkout (strona płatności u Stripe, z przekierowaniem)

### Źródła [DOK]
`docs.stripe.com/api/checkout/sessions/create`, `/checkout/fulfillment`, `/webhooks`, `/api/idempotent_requests`, `/api/refunds/create`, `/refunds`, `/api/balance_transactions/object`, `/payments/payment-intents/asynchronous-capture`, `/keys`, `/keys/restricted-api-keys`, `/currencies`, `/payments/currencies/settlement-payouts`, `/payments/currencies/localize-prices/adaptive-pricing`, `/receipts`, `/get-started/account/statement-descriptors`, `/testing`, `/disputes/how-disputes-work`, `/rate-limits`, `/api/versioning`.

### Środowiska i klucze [DOK]
| | Tryb produkcyjny (live) | Środowisko testowe (sandbox) |
|---|---|---|
| API | `https://api.stripe.com` (ten sam adres) | `https://api.stripe.com` — o trybie decyduje klucz |
| Klucz tajny | `sk_live_…` (pełny) albo `rk_live_…` (ograniczony) | `sk_test_…` / `rk_test_…` |
| Panel | `dashboard.stripe.com` | ten sam panel po przełączeniu na sandbox |
| Sekret podpisu webhooka | `whsec_…`, osobny dla KAŻDEGO punktu końcowego | osobny punkt końcowy i osobny sekret |
| Pole `livemode` w obiektach i zdarzeniach | `true` | `false` |
| Ponowienia webhooków | do 3 dni, rosnące odstępy | 3 razy w ciągu kilku godzin |
| Limit żądań | 100 / s | 25 / s |

- Obiekty sandboxa i trybu produkcyjnego są rozdzielone; klucz jednego trybu nie widzi drugiego (`/keys`).
- Klucz tajny w trybie produkcyjnym jest pokazywany RAZ, przy utworzeniu; w sandboxie można go odsłonić ponownie (`/keys`).
- Wersja API: bieżąca to `2026-11-18.endive`; żądanie może ją wymusić nagłówkiem `Stripe-Version`; zdarzenia webhooka mają wersję ustawioną przy tworzeniu punktu końcowego, a gdy jej nie ustawiono — domyślną wersję konta (`/api/versioning`).

### Autoryzacja i format żądań [DOK]
Każde żądanie niesie klucz tajny (przykłady w dokumentacji: `curl -u "KLUCZ:"`, czyli HTTP Basic z kluczem jako nazwą użytkownika i pustym hasłem). Ciało żądań v1: `application/x-www-form-urlencoded`, pola zagnieżdżone w nawiasach (`line_items[0][quantity]=1`). Kwoty w najmniejszej jednostce waluty (PLN, EUR, USD są dwudziesiętne: 10,99 → `1099`) (`/currencies`). Wszystkie żądania `POST` v1 przyjmują nagłówek `Idempotency-Key` (do 255 znaków; Stripe pamięta klucz co najmniej 24 h; powtórka z tym samym kluczem zwraca ZAPISANĄ pierwszą odpowiedź — także błąd 500; te same klucze z innymi parametrami → błąd) (`/api/idempotent_requests`).

### Utworzenie sesji: `POST /v1/checkout/sessions`
Parametry, których używamy (opis i ograniczenia **[DOK]** `/api/checkout/sessions/create`; dobór wartości **[ZAŁ]**):

| Pole formularza | Wartość | Uwagi |
|---|---|---|
| `mode` | `payment` | wymagane |
| `line_items[0][price_data][currency]` | `pln` / `eur` / `usd` | małymi literami; waluta PRÓBY (= waluta zgłoszenia w chwili utworzenia) |
| `line_items[0][price_data][unit_amount]` | kwota w groszach / centach | liczy serwer (`onlinePayAmount`) |
| `line_items[0][price_data][product_data][name]` | tytuł eventu + „— zgłoszenie <id>” | widoczne na stronie Stripe; bez danych osobowych |
| `line_items[0][quantity]` | `1` | |
| `success_url` | `<strona gościa>/z/<token>?pay=return` | wymagane dla strony hostowanej |
| `cancel_url` | `<strona gościa>/z/<token>?pay=cancel` | Stripe pokazuje wtedy przycisk „wstecz” |
| `client_reference_id` | nasz identyfikator próby (`OnlinePayment.crc`, `icpe-<uuid>`) | do 200 znaków |
| `metadata[icpe_attempt]`, `metadata[icpe_registration]` | `crc`, id zgłoszenia | metadane SESJI |
| `payment_intent_data[metadata][icpe_attempt]`, `…[icpe_registration]` | to samo | metadane PŁATNOŚCI — po nich rozpoznajemy zwroty i spory (zdarzenia `charge.*`, `refund.*` nie niosą metadanych sesji) |
| `payment_intent_data[description]` | „ICPE Mission — <tytuł eventu> — <id zgłoszenia>” | widoczne w panelu Stripe |
| `payment_intent_data[statement_descriptor_suffix]` | np. `EVENT REG` | tylko dla kart; pełny opis na wyciągu = `PREFIKS* SUFIKS`, łącznie do 22 znaków; sufiks ≤ 10 znaków mieści się zawsze; tylko litery łacińskie, co najmniej jedna litera, bez `< > \ ' " *` |
| `customer_email` | e-mail zgłaszającego | pole e-mail na stronie Stripe wypełnione; NIE ustawiamy `payment_intent_data[receipt_email]` (wymusza paragon Stripe mimo wyłączonych e-maili — `/receipts`) |
| `expires_at` | teraz + 60 min (epoka w sekundach) | dozwolone 30 min – 24 h od utworzenia; domyślnie 24 h |
| `locale` | `pl` / `en` / `it` / `ko` / `zh` z języka zgłoszenia | wszystkie pięć są na liście dozwolonych wartości; brak → język przeglądarki |
| `payment_method_types[0]` | `card` | jawna lista: tylko karta (decyzja 1 i 2: BLIK / P24 dla Polaków obsługuje Tpay; brak metod z opóźnionym potwierdzeniem) |
| `adaptive_pricing[enabled]` | `false` | patrz niżej „Adaptive Pricing” |
| `submit_type` | `pay` | |

Nagłówki: `Authorization` (klucz), `Content-Type: application/x-www-form-urlencoded`, `Stripe-Version: 2026-11-18.endive` (przypięta w kodzie), `Idempotency-Key: icpe-cs-<id próby>`.

Przykład ciała żądania (pola formularza; wartości przykładowe, jedna para na wiersz dla czytelności — w żądaniu łączone znakiem `&` i kodowane):
```
mode=payment
line_items[0][quantity]=1
line_items[0][price_data][currency]=eur
line_items[0][price_data][unit_amount]=12500
line_items[0][price_data][product_data][name]=United In Mission 2027 — zgłoszenie cmf0example
success_url=https://rejestracja.icpemission.pl/z/TOKEN-ZGLOSZENIA?pay=return
cancel_url=https://rejestracja.icpemission.pl/z/TOKEN-ZGLOSZENIA?pay=cancel
client_reference_id=icpe-0123456789abcdef0123456789abcdef
metadata[icpe_attempt]=icpe-0123456789abcdef0123456789abcdef
metadata[icpe_registration]=cmf0example
payment_intent_data[metadata][icpe_attempt]=icpe-0123456789abcdef0123456789abcdef
payment_intent_data[metadata][icpe_registration]=cmf0example
payment_intent_data[description]=ICPE Mission — United In Mission 2027 — cmf0example
payment_intent_data[statement_descriptor_suffix]=EVENT REG
customer_email=gosc@example.com
expires_at=1797000000
locale=it
payment_method_types[0]=card
adaptive_pricing[enabled]=false
submit_type=pay
```

### Co wraca [DOK]
Obiekt sesji: `id` (`cs_test_…` / `cs_live_…`), `url` (adres strony płatności, w przykładzie dokumentacji `https://checkout.stripe.com/c/pay/cs_…`), `status` (`open`), `payment_status` (`unpaid`), `amount_total`, `currency`, `expires_at`, `livemode`, `client_reference_id`, `metadata`, `payment_intent` (w przykładzie `null` zaraz po utworzeniu). Gościa przekierowujemy na `url`.

### Zdarzenia i ich kolejność
- **[DOK]** Po opłaceniu Stripe tworzy `checkout.session.completed`. Dla metod z opóźnionym potwierdzeniem sesja kończy się ze stanem „w toku”, a wynik przychodzi później jako `checkout.session.async_payment_succeeded` albo `checkout.session.async_payment_failed`; o tym, czy sesja wymaga realizacji, decyduje `payment_status` (dokumentacja: realizować, gdy `payment_status` ≠ `unpaid`) (`/checkout/fulfillment`).
- **[DOK]** Równolegle powstają zdarzenia płatności: `payment_intent.succeeded`, `charge.succeeded`, a później `charge.updated` — dopiero ono niesie identyfikator transakcji salda (`balance_transaction`), bo przy domyślnym przechwyceniu asynchronicznym pole to jest puste w `payment_intent.succeeded` i `charge.succeeded`; Stripe deklaruje `charge.updated` do godziny po potwierdzeniu płatności (`/payments/payment-intents/asynchronous-capture`).
- **[DOK]** Stripe NIE gwarantuje kolejności dostarczania zdarzeń i może dostarczyć to samo zdarzenie więcej niż raz; zaleca zapamiętywanie identyfikatorów zdarzeń, a dla „bliźniaczych” zdarzeń — identyfikatora obiektu z `data.object` i typu (`/webhooks`).
- **[DOK]** Zwroty: `refund.created`, `refund.updated`, `refund.failed`, `charge.refunded` (także przy zwrocie częściowym); `charge.refund.updated` jest przestarzałe (`/refunds`).
- **[DOK]** Gdy istnieje punkt końcowy nasłuchujący `checkout.session.completed` i ustawiono `success_url`, Checkout czeka do 10 sekund na odpowiedź naszego serwera, zanim przekieruje gościa (`/checkout/fulfillment`).
- **[ZAŁ]** Sesja, która wygasła bez zapłaty, daje `checkout.session.expired` (nazwa zdarzenia z listy w zleceniu; strony z katalogiem zdarzeń nie pobrano).

### Dlaczego powrót na `success_url` nie dowodzi zapłaty [DOK]
Dokumentacja wprost: nie wolno opierać realizacji tylko na stronie powrotu, bo nie ma gwarancji, że klient ją odwiedzi (np. zapłaci i straci połączenie), a adres powrotu każdy może otworzyć sam. Źródłem prawdy jest podpisane zdarzenie albo odczyt sesji z API naszym kluczem. Dokumentacja zaleca oba naraz: webhook (obowiązkowo) oraz dodatkowe uruchomienie tej samej, idempotentnej funkcji realizacji przy powrocie gościa (webhook bywa opóźniony).

### Adaptive Pricing — do WYŁĄCZENIA [DOK]
Checkout potrafi sam zaproponować gościowi zapłatę w jego walucie lokalnej; kurs zawiera wtedy opłatę 2–4%, którą płaci KLIENT (`/payments/currencies/localize-prices/adaptive-pricing`). To sprzeczne z decyzją 1 (stałe cenniki w trzech walutach) i 3 (gościowi nic nie doliczamy). Sesja i płatność i tak raportują kwotę w naszej walucie (pole `presentment_details` pokazuje, co faktycznie zobaczył klient), więc księgowanie by działało, ale gość widziałby inną kwotę niż w zgłoszeniu. Wyłączamy w dwóch miejscach: w panelu (`dashboard.stripe.com/settings/adaptive-pricing`, osobno sandbox i tryb produkcyjny) i parametrem sesji `adaptive_pricing[enabled]=false`.

### Minimalne kwoty [DOK]
0,50 USD, 0,50 EUR, 2,00 PLN. Gdy obciążenie wymaga przewalutowania na walutę rozliczenia konta, musi spełnić minimum waluty ROZLICZENIA po przeliczeniu (`/currencies`). Dla konta rozliczanego w PLN oznacza to, że każda płatność musi być warta co najmniej 2,00 PLN.

### Waluty: obciążenia i rozliczenia [DOK]
Stripe pozwala obciążać w ponad 135 walutach („presentment”), a środki trafiają do salda w walucie rozliczenia („settlement”). Gdy waluta obciążenia nie jest walutą rozliczenia konta, Stripe przelicza ją na domyślną walutę kraju konta; rozliczanie w dodatkowych walutach wymaga włączenia tej waluty i podpięcia rachunku bankowego w tej walucie (ustawienia wypłat w panelu) i ma własną opłatę (`/currencies`, `/payments/currencies/settlement-payouts`). Które waluty rozliczenia są dostępne dla konta w Polsce — sekcja 11.

### Zwroty [DOK]
`POST /v1/refunds` z `payment_intent=pi_…` (albo `charge=ch_…`); bez `amount` = pełny, z `amount` (najmniejsza jednostka) = częściowy; można zwracać wielokrotnie do wyczerpania kwoty; próba zwrotu ponad resztę albo płatności już zwróconej kończy się błędem; `reason`: `duplicate` / `fraudulent` / `requested_by_customer`; `metadata` dozwolone. Odpowiedź: obiekt `re_…` ze `status` (`pending`, `requires_action`, `succeeded`, `failed`, `canceled`), `balance_transaction`, `payment_intent`, `charge`. Zwrot wraca wyłącznie na pierwotną kartę. Prowizja Stripe z pierwotnej transakcji NIE jest oddawana. Zwrot idzie z dostępnego salda Stripe; gdy saldo nie wystarcza, zwrot kartowy czeka jako `pending`, a po 45 dniach bez środków przechodzi w `failed` (`insufficient_funds`). Zwrot może też zawieść później (np. zamknięta karta) — wtedy `refund.failed`. Zwrot kartowy można anulować w panelu Stripe w ciągu 30 minut (`/refunds`, `/api/refunds/create`).

### Spory (chargeback) [DOK]
Gdy bank klienta otwiera spór, Stripe od razu pobiera z salda sporną kwotę i ewentualną opłatę za spór; w trakcie otwartego sporu NIE można zlecić zwrotu tej płatności; termin odpowiedzi zwykle 7–21 dni; wynik `won` (środki wracają) albo `lost`. Zapytania przedsporowe mają statusy `warning_*`. Klient ma zwykle 120 dni na spór, a przy usłudze w przyszłości (wydarzenie) okno liczy się na ogół od daty wydarzenia (`/disputes/how-disputes-work`).

## 2. Projekt API (na bazie architektury Tpay)

### Stan obecny [KOD]
- `api/src/payments/tpay-config.ts`: `PAYMENTS_MODE` to dokładnie `tpay` albo wszystko inne = `mock`; `configuredOnlineProviders()` zwraca `['tpay']` albo `[]`; importują go też `registrations/payment-plan.service.ts` i `registrations/registrations.service.ts` (bez importu modułu płatności).
- `online-payments.service.ts`: `unavailable()` odrzuca walutę ≠ PLN (`CURRENCY`) i wymaga `onlineProviderFor(...) === 'tpay'`; `pay()` ma `provider: 'tpay'` i `currency: 'PLN'` wpisane na sztywno, komunikaty z „zł”; próba świeższa niż 15 min na tę samą kwotę jest używana ponownie; limit 12 prób na dobę; próby starsze niż 24 h → `EXPIRED`.
- Księgowanie Tpay: w jednej transakcji bazy `onlinePayment.updateMany` z warunkiem `status notIn [PAID, REFUNDED]` i `paymentId: null` (wynik 0 = już zaksięgowane), `payment.create`, zapis `paymentId`; potem `syncStatus`, maile.
- `OnlinePayment` ma już `provider`, `crc @unique`, `externalId @unique?`, `title`, `amount`, `currency`, `paymentUrl`, `paymentId @unique?`, `testMode`, `raw`.
- `refunds.service.ts`: tylko `provider === 'tpay'` i tylko PLN; blokada `PaymentRefund.lockKey @unique`; odpowiedź niejednoznaczna → `UNCERTAIN`, bez ponowienia, ręczne rozstrzygnięcie.
- `refund-ledger.ts` (`netPaidByPayment`): zwroty czyta tylko dla `provider === 'tpay'`.
- `payment-plan.service.ts`: `SUM_PROVIDERS = [...PARTIAL_PROVIDERS, 'tpay']`; `paidMap` sumuje `Payment.amount` BEZ patrzenia na walutę; `paymentsOf` liczy `refundable` tylko dla Tpay w PLN; przypomnienia o ratach ustawiają `payOnline`, gdy `onlineProviderFor(...) === 'tpay'`.
- `payments.controller.ts`: `POST payments/webhook/tpay` jest PRZED ogólnym `payments/webhook/:provider` (który nic nie księguje); `main.ts` ma `rawBody: true`.
- `admin/registration-admin.service.ts` (`deleteTestPayment`): tylko `provider: 'tpay'`.
- Front: `PaymentsScreen.tsx` i `registrationsExport.ts` mają już etykietę `stripe: 'Stripe'`; reszta warunków to `p.provider === 'tpay'`.
- `shared/src/onlinePayments.ts`: `OnlineProvider = 'tpay'`, `ONLINE_MIN_AMOUNT = 1`, `onlineProviderFor(kraj, język, skonfigurowani)`. Lustro: `api/src/_shared/`.

### Schemat bazy (wyłącznie addytywnie, `prisma db push`)
1. `OnlinePayment` — bez zmian struktury. Dla Stripe: `provider = 'stripe'`, `crc` = nasz identyfikator próby (→ `client_reference_id`), `externalId` = `cs_…`, `title` = `pi_…` (po opłaceniu), `paymentUrl` = adres sesji, `currency` = waluta próby, `raw` = skrót zdarzenia (bez e-maila i danych karty). Nowe pole NIEunikalne: `expiresAt DateTime?` (koniec ważności sesji; do ponownego użycia linku).
2. `PaymentRefund` — bez zmian struktury; `source` dostaje nowe wartości `'stripe-webhook'` (zwrot zlecony w panelu Stripe) obok `'panel'`; `externalId` = `re_…`. NIE dodajemy unikalności do istniejącej tabeli (ryzyko `db push`, jak w planie 20) — duplikaty wyklucza blokada doradcza na wpłatę (niżej).
3. Nowa tabela `PaymentFee` (sekcja 3).
4. Nowa tabela `StripeEvent`: `id String @id` (identyfikator zdarzenia `evt_…`), `type String`, `objectId String?`, `livemode Boolean`, `outcome String` (`booked` / `duplicate` / `ignored` / `alert`), `createdAt`. Cel: deduplikacja zdarzeń zalecana przez dokumentację i ślad diagnostyczny (bez treści zdarzenia). Wiersze starsze niż 90 dni można kasować.
5. `Payment` — bez zmian struktury. Dla Stripe: `provider = 'stripe'`, `method = 'ONLINE'`, `externalId = pi_…`, `currency` = waluta obciążenia, `raw = { paidAt, title: pi_…, sessionId, onlinePaymentId, expected, testMode?, mismatch?, currencyMismatch?, dispute? }`.

### Pliki
- nowe: `api/src/payments/payments-config.ts` (tryby i lista dostawców — czysty helper na `process.env`), `stripe-config.ts`, `stripe.service.ts` (klient HTTP), `stripe-verify.ts` (czysta weryfikacja podpisu), `stripe-webhook.service.ts` (obsługa zdarzeń; albo metody w `online-payments.service.ts`, jeśli plik nie urośnie ponad miarę), `payment-fees.service.ts` (prowizje, księga dla CSV), `api/test/stripe-verify.test.ts`;
- zmiany: `tpay-config.ts` (czyta tryb z `payments-config.ts`; `configuredOnlineProviders` zostaje jako re-eksport, żeby nie ruszać importów), `online-payments.service.ts`, `refunds.service.ts`, `refund-ledger.ts`, `payments.controller.ts`, `payments.module.ts`, `registrations/payment-plan.service.ts`, `registrations/registrations.service.ts`, `admin/registration-admin.service.ts`, `notifications/notifications.service.ts` (teksty alertów i maili z nazwą operatora), `prisma/schema.prisma`, `render.yaml`, `shared/src/onlinePayments.ts` (+ test, + lustro `api/src/_shared/`), `CONTRACT.md`, `session_notes.md`.

### `stripe.service.ts` — klient (wzorem `tpay.service.ts`)
Wbudowany `fetch`, limit czasu 15 s, `redirect: 'error'`, klasa błędu `StripeError` z komunikatem bez sekretów i bez treści odpowiedzi. Metody:
| Metoda | Żądanie | Uwagi |
|---|---|---|
| `createCheckoutSession(input)` | `POST /v1/checkout/sessions` | `Idempotency-Key: icpe-cs-<id próby>`; z odpowiedzi tylko `id`, `url`, `expires_at`, `livemode`; `url` przyjmujemy wyłącznie, gdy `https:` i host DOKŁADNIE `checkout.stripe.com` **[ZAŁ]** (odpowiedź API nie może stać się otwartym przekierowaniem) |
| `retrieveSession(id)` | `GET /v1/checkout/sessions/{id}` | sprawdzenie przy powrocie gościa |
| `expireSession(id)` | `POST /v1/checkout/sessions/{id}/expire` **[ZAŁ]** | przy zmianie waluty / anulowaniu zgłoszenia |
| `retrievePaymentIntent(id)` | `GET /v1/payment_intents/{id}?expand[]=latest_charge.balance_transaction` | rozwinięcie `latest_charge.balance_transaction` jest wymienione w dokumentacji przechwycenia asynchronicznego **[DOK]**; transakcja salda może jeszcze nie istnieć |
| `retrieveBalanceTransaction(id)` | `GET /v1/balance_transactions/{id}` | prowizja, netto, kurs |
| `createRefund(pi, amount?, refundId)` | `POST /v1/refunds` | `payment_intent`, opcjonalnie `amount`, `reason=requested_by_customer`, `metadata[icpe_refund]=<PaymentRefund.id>`, `Idempotency-Key: icpe-refund-<PaymentRefund.id>` |
| `listRefunds(pi)` | `GET /v1/refunds?payment_intent=pi_…` **[ZAŁ]** | uzgadnianie zwrotu „do wyjaśnienia” |
Wynik zwrotu w tym samym kształcie co `TpayRefundResult` (`ok` / `rejected` / `uncertain`), żeby `RefundsService` miał jedną ścieżkę. HTTP 429 → jedno ponowienie po krótkiej przerwie tylko dla `GET` (dokumentacja zaleca rosnące odstępy; nasze natężenie jest o rzędy wielkości poniżej limitów).

### `stripe-verify.ts` — czysta funkcja (bez Nest, bez sieci, nic nie loguje)
```ts
export type StripeVerifyFailure =
  | 'NOT_CONFIGURED' | 'NO_BODY' | 'NO_SIGNATURE' | 'BAD_HEADER' | 'NO_TIMESTAMP' | 'NO_V1'
  | 'BAD_SIGNATURE' | 'TIMESTAMP_OUT_OF_TOLERANCE' | 'BAD_JSON' | 'BAD_EVENT' | 'LIVEMODE_MISMATCH';
export type StripeVerifyResult =
  | { ok: true; event: { id: string; type: string; livemode: boolean; created: number; object: Record<string, unknown> } }
  | { ok: false; reason: StripeVerifyFailure };
export function verifyStripeEvent(input: {
  rawBody: Buffer | string | null | undefined;   // dokładnie te bajty, które przyszły
  header: string | null | undefined;             // wartość nagłówka Stripe-Signature
  secret: string;                                // sekret punktu końcowego (whsec_…)
  expectLivemode: boolean;                       // STRIPE_ENV === 'live'
  toleranceSec?: number;                         // domyślnie 300
  now?: Date;
}): StripeVerifyResult;
```
Kroki — sekcja 5. Przypadki testowe (`api/test/stripe-verify.test.ts`, uruchamiane samym Node, podpisy liczone w teście z atrapą sekretu `whsec_PRZYKLAD`):
1. poprawny podpis, czas bieżący → `ok`, zwrócone `id`, `type`, `livemode`, `object`;
2. brak ciała / puste ciało → `NO_BODY`; brak nagłówka → `NO_SIGNATURE`; pusty sekret → `NOT_CONFIGURED`;
3. nagłówek bez `t=` → `NO_TIMESTAMP`; `t` nieliczbowe / ujemne → `BAD_HEADER`; brak `v1=` (samo `v0=`) → `NO_V1`;
4. `v0` poprawne, `v1` błędne → `BAD_SIGNATURE` (schemat `v0` zawsze ignorowany);
5. dwa wpisy `v1`, poprawny jest drugi (rotacja sekretu) → `ok`;
6. dodatkowe wpisy `secret=…`, `destination=…`, `payload=…` i nieznany wpis `x=1`, dowolna kolejność → `ok` (nieznane wpisy pomijane);
7. ciało zmienione o jeden bajt (spacja, zmiana kolejności kluczy JSON) → `BAD_SIGNATURE`;
8. podpis policzony innym sekretem → `BAD_SIGNATURE`;
9. `v1` o złej długości / nieszesnastkowe → `BAD_SIGNATURE`, bez wyjątku z `timingSafeEqual`;
10. znacznik czasu starszy niż 300 s → `TIMESTAMP_OUT_OF_TOLERANCE`; z przyszłości o ponad 300 s → to samo; dokładnie na granicy → `ok`;
11. `toleranceSec: 0` nie wyłącza sprawdzenia (traktowane jak domyślne 300) — dokumentacja ostrzega, że 0 w bibliotekach wyłącza kontrolę świeżości;
12. poprawny podpis, ciało nie jest JSON-em → `BAD_JSON`; JSON bez `id` / `type` / `data.object` → `BAD_EVENT`;
13. `livemode: false` przy `expectLivemode: true` → `LIVEMODE_MISMATCH`; odwrotnie → to samo;
14. ciało jako `string` i jako `Buffer` dają ten sam wynik; znaki spoza ASCII w ciele (UTF-8) → `ok`;
15. nagłówek dłuższy niż 4 KB albo z ponad 20 wpisami → `BAD_HEADER`.

### Reguła „kto co widzi” — `shared/src/onlinePayments.ts`
**Stan w trakcie pisania planu (12.12.2026, zmiany agenta wielowalutowości jeszcze NIEzacommitowane) [KOD]:** `shared/src/onlinePayments.ts` ma już `onlineProvidersFor(country, language, configured, currency?)` (lista w kolejności pierwszeństwa), `ONLINE_PROVIDER_CURRENCIES = { tpay: ['PLN'] }`, `providerSupportsCurrency` i komentarz „PUNKT ZACZEPIENIA dla Stripe”; `onlineProviderFor` jest już nakładką zwracającą pierwszy element. Plan korzysta z tego punktu zaczepienia — implementujący ma najpierw przeczytać ostateczną wersję tego pliku i dopasować się do niej (kolejność argumentów!), a nie do szkicu poniżej.
```ts
export type OnlineProvider = 'tpay' | 'stripe';
export const ONLINE_PROVIDER_CURRENCIES = { tpay: ['PLN'], stripe: ['PLN', 'EUR', 'USD'] };
/** Lista dostawców dla zgłoszenia, w kolejności wyświetlania (sygnatura jak w kodzie wielowalutowości). */
export function onlineProvidersFor(country, language, configured, currency?): OnlineProvider[];
/** Najmniejsza kwota techniczna dostawcy w danej walucie. */
export function onlineMinAmount(provider: OnlineProvider, currency: string): number;
```
- `tpay`: skonfigurowany ORAZ waluta PLN ORAZ „Polak” wg dotychczasowej reguły (najpierw kraj, przy braku kraju język) — bez zmian.
- `stripe`: skonfigurowany ORAZ waluta ∈ PLN / EUR / USD. Bez warunku kraju (decyzja 1: wszyscy goście).
- Wynik: Polska + PLN → `['tpay', 'stripe']`; pozostali → `['stripe']`; waluta spoza trójki → `[]`. Kolejność dla Polaków: Tpay pierwszy **[ZAŁ]** (dotychczasowy, znany kanał; karta obok).
- `onlineProviderFor` zostaje jako cienka nakładka (`onlineProvidersFor(...)[0] ?? null`) do czasu przepięcia wszystkich wywołań; testy istniejące nie mogą się zmienić. Uwaga: wywołania, które nie przekazują waluty, nie mogą dostać Stripe „przez przypadek” — przy przepinaniu każde wywołanie ma podawać walutę zgłoszenia.
- Minimum techniczne (gdy nic nie jest jeszcze wymagalne): Tpay 1 PLN (jak dziś); Stripe 2 PLN / 1 EUR / 1 USD **[ZAŁ]** — powyżej minimów Stripe i powyżej równowartości 2 PLN przy rozliczeniu w PLN. `onlinePayBounds` dostaje opcjonalny parametr `minTechnical` (domyślnie dotychczasowe 1) — istniejące testy bez zmian. Gdy pozostała kwota jest mniejsza niż minimum dostawcy, ten dostawca jest niedostępny dla tej wpłaty (powód `BELOW_PROVIDER_MIN`, komunikat: „Tak małą kwotę prosimy wpłacić przelewem”).

### Endpointy
1. `GET /payments/config` (publiczny) — addytywnie: `{ providers: ['tpay','stripe'], byCurrency: { PLN: ['tpay','stripe'], EUR: ['stripe'], USD: ['stripe'] }, minAmount: { tpay: { PLN: 1 }, stripe: { PLN: 2, EUR: 1, USD: 1 } } }`. `providers` zostaje (stary front). W trybie `mock` wszystko puste. Lista `byCurrency` mówi tylko, co jest skonfigurowane; o tym, co widzi konkretny gość, decyduje `onlineProvidersFor` (kraj!).
2. `GET /registrations/manage/:token/payments` — addytywnie: `online: { available, provider, providers: OnlineProvider[], reason, min: { tpay?: number, stripe?: number } }`. `provider` (pierwszy z listy) zostaje dla starego frontu. `lastAttempt` dostaje `provider`. W wierszach wpłat `source` zostaje `'online'`, dochodzi `operator: 'tpay' | 'stripe' | null`.
3. `POST /registrations/manage/:token/pay` — ciało `{ mode, amount?, provider? }`. Brak `provider` → pierwszy dostępny (zgodność ze starym frontem i z linkami w mailach). `provider` spoza listy dla tego zgłoszenia → 403 z komunikatem. Odpowiedź `{ redirectUrl, amount, currency, provider }`. Kwotę i walutę liczy serwer; waluta = `Registration.currency` w chwili żądania.
4. `POST /registrations/manage/:token/pay/refresh` (nowy) — „sprawdź teraz”: dla ostatniej próby Stripe w stanie `PENDING` tego zgłoszenia serwer SAM czyta sesję z API (`retrieveSession(OnlinePayment.externalId)`) i uruchamia tę samą funkcję księgowania co webhook. Niczego nie przyjmuje z przeglądarki poza tokenem zgłoszenia. Limit: raz na 10 s na zgłoszenie, najwyżej 20 na dobę. To zalecane w dokumentacji „uruchomienie realizacji przy powrocie” i zabezpieczenie na czas, gdy `icpe-api` śpi (plan `free` w `render.yaml`) i pierwsze dostarczenie webhooka przepada.
5. `POST /payments/webhook/stripe` (nowy; trasa PRZED `payments/webhook/:provider`) — surowe ciało (`req.rawBody`), nagłówek `stripe-signature`; odpowiedzi w sekcji 5.
6. `GET /admin/payments/online-status` — addytywnie blok `stripe: { enabled, env, ready, missing[], keys: { secretKey, webhookSecret, apiPublicUrl }, keyKind: 'restricted' | 'full' | null, keyModeMatches: boolean, webhookUrl, apiVersion }` — wyłącznie tak / nie i rodzaj klucza z PREFIKSU; żadnych wartości. Dotychczasowe pola Tpay bez zmian.
7. `POST /admin/payments/:paymentId/refund` i `…/refunds/:refundId/resolve` — te same trasy, obsługa `provider === 'stripe'`.
8. `GET /admin/instances/:id/payments-ledger` (nowy, JWT admina) — księga do kafli i CSV (sekcja 3). `POST /admin/payments/:paymentId/refresh-fee` (nowy) — ponowne doczytanie prowizji jednej wpłaty.
9. `DELETE /admin/payments/:paymentId/test` — dopuścić także wpłatę testową Stripe (te same warunki: znacznik testu na wpłacie ORAZ na próbie); usuwa też jej wiersze `PaymentFee`.

### Utworzenie płatności Stripe — `pay()` (różnice względem Tpay)
1. `unavailable()`: zamiast `CURRENCY` + `NOT_ELIGIBLE` — `onlineProvidersFor(kraj, język, skonfigurowani, waluta)`; pusta lista → `NOT_ELIGIBLE` (albo `CURRENCY`, gdy waluta spoza obsługiwanych); wybrany dostawca spoza listy → `PROVIDER_NOT_AVAILABLE`.
2. Granice kwot jak dziś (`onlinePayBounds` / `onlinePayAmount`), z minimum technicznym dostawcy. Komunikaty o kwotach przez `formatMoney(kwota, waluta, język)` zamiast „zł”.
3. Ponowne użycie: próba `stripe`, `PENDING`, ta sama kwota i WALUTA, `expiresAt` dalej niż 10 min → ten sam `paymentUrl`.
4. Limit 12 prób na dobę na zgłoszenie — wspólny dla obu dostawców (jak dziś).
5. `OnlinePayment.create` (`provider: 'stripe'`, `crc`, kwota, waluta, `purpose`, `CREATED`) → `createCheckoutSession` → `update` (`externalId = cs_…`, `paymentUrl`, `expiresAt`, `testMode = !livemode`, `PENDING`). Błąd → `FAILED`, HTTP 502 z ogólnym komunikatem; w logu tylko id próby i ogólny powód.
6. `livemode` z odpowiedzi musi zgadzać się ze `STRIPE_ENV`; niezgodność → `FAILED`, HTTP 503, alert do organizatora (pomylone klucze).

### Księgowanie — które zdarzenie jest źródłem prawdy
**Źródło prawdy: sesja Checkout z `payment_status = 'paid'`**, dostarczona zdarzeniem `checkout.session.completed` albo `checkout.session.async_payment_succeeded`, albo odczytana przez `pay/refresh`. Uzasadnienie:
- to zdarzenie dokumentacja wskazuje do realizacji zamówień z Checkout **[DOK]**;
- sesja niesie wszystko, czego potrzebujemy do bezpiecznego dopasowania: `client_reference_id`, `metadata`, `amount_total`, `currency`, `payment_intent`, `livemode`;
- Checkout czeka do 10 s na naszą odpowiedź na to zdarzenie przed przekierowaniem **[DOK]** — gość zwykle wraca na już zaksięgowaną wpłatę.

**`payment_intent.succeeded` NIE księguje i NIE jest subskrybowane** (gdyby mimo to przyszło — odpowiedź 200, wpis `ignored`). Dzięki temu jedna płatność ma dokładnie jedno zdarzenie księgujące z dwóch wzajemnie wykluczających się typów, a dodatkowo działają trzy zabezpieczenia:
1. deduplikacja zdarzeń: `StripeEvent.id` (to samo zdarzenie dostarczone ponownie → 200 bez pracy);
2. „zajęcie” próby jak w Tpay: `onlinePayment.updateMany({ where: { id, status: { notIn: ['PAID','REFUNDED'] }, paymentId: null } })` w tej samej transakcji co `payment.create` — wynik 0 = już zaksięgowane (webhook i `pay/refresh` równocześnie, `completed` i `async_payment_succeeded` dla tej samej sesji);
3. `OnlinePayment.paymentId @unique` i `externalId @unique` (już w schemacie).

Funkcja `bookStripeSession(session, źródło)` (jedna, wołana z webhooka i z `pay/refresh`):
1. `client_reference_id` / `metadata.icpe_attempt` → próba (`OnlinePayment.crc`). Brak naszych metadanych → to nie nasza płatność (konto Stripe może obsługiwać coś jeszcze): 200, `ignored`, bez alertu. Metadane są, a próby nie ma → alert `UNKNOWN_ATTEMPT`, 200.
2. `session.id === attempt.externalId` (inaczej alert, bez księgowania).
3. `payment_status`: `paid` → dalej; `unpaid` → nic (czekamy na `async_payment_succeeded`); `no_payment_required` → alert.
4. Waluta: `session.currency.toUpperCase() === attempt.currency`; kwota: `session.amount_total === toGrosze(attempt.amount)`. Niezgodność waluty → NIE księgujemy automatycznie, alert `CURRENCY` (jak w Tpay). Niezgodność kwoty przy zgodnej walucie → księgujemy faktyczną kwotę ze znacznikiem `mismatch` + alert `AMOUNT_MISMATCH` (jak w Tpay; przy `price_data` z naszą kwotą i wyłączonym Adaptive Pricing nie powinno się zdarzyć).
5. Transakcja bazy: zajęcie próby (`PAID`, `paidAmount`, `paidAt`, `title = pi_…`, `testMode`, `raw` = `{ sessionId, paymentIntent, amount_total, currency, payment_status, eventId }`) → `payment.create` (`provider: 'stripe'`, `method: 'ONLINE'`, `status: 'PAID'`, kwota i waluta z sesji, `externalId = pi_…`) → zapis `paymentId`.
6. Po transakcji (błędy nie cofają księgowania): `syncStatus`, maile (`afterBooked` — „Otrzymaliśmy wpłatę”, alerty `OVERPAID`, `CANCELLED_REGISTRATION`), a w tle — pierwsza próba doczytania prowizji (sekcja 3).
7. Waluta wpłaty ≠ BIEŻĄCA `Registration.currency` (ktoś zmienił walutę zgłoszenia po utworzeniu sesji): wpłatę księgujemy (pieniądze naprawdę pobrano) ze znacznikiem `raw.currencyMismatch`, NIE wliczamy do „Wpłacono” (wymaga filtra waluty w `paidMap` — sekcja 9), alert `CURRENCY_CHANGED` z zaleceniem zwrotu.

Płatności asynchroniczne: przy `payment_method_types = card` nie występują, ale obsługa jest kompletna na wypadek zmiany listy metod: `completed` z `unpaid` nic nie księguje; `async_payment_succeeded` księguje; `async_payment_failed` → próba `FAILED`, bez maila do gościa (gość widzi stan na stronie zgłoszenia).

`checkout.session.expired` → próba `EXPIRED` (tylko gdy `CREATED` / `PENDING`). Niezależnie zostaje dotychczasowe wygaszanie prób starszych niż 24 h.

### `SUM_PROVIDERS` i sumy
- `SUM_PROVIDERS = [...PARTIAL_PROVIDERS, 'tpay', 'stripe']`; nowa stała `ONLINE_PROVIDERS = ['tpay', 'stripe']` (shared) używana wszędzie, gdzie dziś stoi `=== 'tpay'` w znaczeniu „wpłata online, którą się zwraca, a nie cofa”: `refund-ledger.ts` (filtr zwrotów), `paymentsOf` (`refundable`), `voidPayment` (bez zmian — dopuszcza tylko `PARTIAL_PROVIDERS`), `deleteTestPayment`, `overview` (`source`), front.
- `paymentsOf`: `refundable` = wpłata online, jej dostawca skonfigurowany, brak zwrotu w toku, brak otwartego sporu; warunek „tylko PLN” zostaje wyłącznie dla Tpay.

### Zwroty — `RefundsService` uogólniony na dostawcę
Kolejność bez zmian: walidacja (`planRefund`) → zajęcie wpłaty wierszem `PENDING` z `lockKey` → ponowne przeliczenie → JEDNO wywołanie operatora → księgowanie w transakcji. Różnice dla Stripe:
- identyfikator: `Payment.externalId` (`pi_…`); waluta zwrotu = waluta wpłaty (`PaymentRefund.currency`), kwota w najmniejszej jednostce; zawsze wysyłamy `amount` (także przy zwrocie całości — prostsze uzgadnianie);
- `Idempotency-Key: icpe-refund-<id wiersza>` + `metadata[icpe_refund]`;
- wynik: `succeeded` albo `pending` → `DONE` (`raw.stripeStatus`; `pending` = Stripe przyjął zwrot i czeka na saldo — w panelu dopisek „oczekuje na środki na saldzie Stripe”); `failed` / `canceled` / `requires_action` w odpowiedzi → `FAILED`, nic nie zwrócono; błąd 4xx → `FAILED` z komunikatem po polsku (już zwrócona, kwota ponad resztę, otwarty spór, brak uprawnień klucza); czas / sieć / 5xx → `UNCERTAIN` jak dziś.
- **Rozstrzyganie `UNCERTAIN` bez zgadywania** (lepiej niż w Tpay): (a) zdarzenie `refund.created` / `refund.updated` z `metadata.icpe_refund` = nasz wiersz → automatyczne `DONE`; (b) przycisk „Sprawdź w Stripe” → `listRefunds(pi)` i szukanie `metadata.icpe_refund`; znaleziony → `DONE`, brak po 10 min → admin może oznaczyć „niewykonany”. Ponowienie z tym samym kluczem idempotencji NIE jest sposobem na 5xx (Stripe odda zapisany błąd 500 **[DOK]**), więc go nie robimy automatycznie.
- Maile i `syncStatus` po zwrocie — bez zmian (`afterRefund`), kwoty w walucie wpłaty.

Zdarzenia zwrotów (idempotencja):
- Wszystkie zdarzenia dotyczące jednej wpłaty przetwarzamy w transakcji z blokadą doradczą na wpłatę (`pg_advisory_xact_lock`, wzorzec z `registrations/addon-stock.ts`; klucz `icpe-payment:<Payment.id>`), a zwrot rozpoznajemy po `PaymentRefund.externalId = re_…`.
- `refund.created` / `refund.updated`: (1) `metadata.icpe_refund` wskazuje nasz wiersz → uzupełnij `externalId`, `PENDING` / `UNCERTAIN` → `DONE`; (2) wiersz z tym `re_…` już jest → nic; (3) nie ma wiersza i nie ma naszych metadanych → **zwrot zlecony w panelu Stripe**: znajdź wpłatę po `payment_intent`, dopisz wiersz `DONE`, `source: 'stripe-webhook'`, `createdBy: 'stripe'`, kwota z `refund.amount`; gdy suma zwrotów = kwota wpłaty → `Payment.status = REFUNDED`, próba `REFUNDED`; mail do organizatora (`REFUND`); mail do gościa NIE jest wysyłany automatycznie (organizator zlecił zwrot poza systemem — decyduje sam).
- Wyścig „nasz `createRefund` jeszcze nie wrócił, a `refund.created` już przyszło”: przypadek (1) — metadane wskazują wiersz `PENDING`, zdarzenie go domyka, a późniejsze `book()` trafia w „już `DONE`” (ta sama ochrona, co dziś dla `chargeback` Tpay).
- `refund.failed` albo `refund.updated` ze `status` `failed` / `canceled`: wiersz `DONE` → `FAILED` (`raw.failure_reason`), wpłata `REFUNDED` → `PAID`, próba `REFUNDED` → `PAID`, `syncStatus`, alert `REFUND_FAILED` do organizatora („pieniądze NIE wróciły do gościa — trzeba je oddać inaczej”). To nowa ścieżka (Tpay jej nie ma) — wymaga osobnego testu.
- `charge.refunded` — tylko siatka bezpieczeństwa: porównaj `charge.amount_refunded` z sumą naszych zwrotów `DONE`; różnica → alert `REFUND_UNMATCHED` (nie księgujemy z niego kwot, bo nie niesie identyfikatorów pojedynczych zwrotów w sposób pewny).

### Spory — bez automatów
Zdarzenia `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`: dopasowanie po `payment_intent` → `Payment`. Skutki: (1) znacznik na wpłacie `raw.dispute = { id, status, amount, currency, reason, openedAt, closedAt? }`; (2) mail do organizatora przy `created` i `closed` (kwota, gość, event, link do panelu Stripe ▸ Disputes, przypomnienie o terminie odpowiedzi); (3) w „Płatnościach” znacznik „SPÓR” / „SPÓR PRZEGRANY” / „SPÓR WYGRANY” i wyłączony przycisk „Zwróć” w trakcie sporu (Stripe i tak odmówi **[DOK]**); (4) wiersze `PaymentFee` typu `dispute` dla księgowości (sekcja 3). NIE zmieniamy „Wpłacono”, statusu zgłoszenia ani statusu wpłaty — przegrany spór organizator rozlicza ręcznie (np. anulując zgłoszenie); w „Pomocy” opis, co zrobić.

## 3. Prowizje i kwota netto

### Skąd wziąć `fee` i `net` [DOK]
- Każdy ruch na saldzie Stripe ma „transakcję salda” (`txn_…`): `amount` (brutto), `fee` (prowizje, liczba dodatnia), `net` (= `amount` − `fee`), `currency` (waluta SALDA, czyli rozliczenia), `exchange_rate` (gdy było przewalutowanie: kwota źródłowa × kurs = kwota docelowa, obie w najmniejszych jednostkach), `fee_details[]` (rozbicie: `amount`, `currency`, `type`, `description`), `available_on`, `status` (`pending` / `available`), `type` (`charge`, `refund`, `adjustment`, …), `reporting_category` (`/api/balance_transactions/object`).
- Wpłata: `charge.balance_transaction`. Zwrot: `refund.balance_transaction` (pole widoczne w przykładzie odpowiedzi `POST /v1/refunds`).
- **Moment dostępności:** przy domyślnym przechwyceniu asynchronicznym `balance_transaction` jest `null` w odpowiedzi API, w `charge.succeeded` i w `payment_intent.succeeded`; pojawia się w zdarzeniu `charge.updated` (deklarowane do godziny po płatności). Rozwinięcie `latest_charge.balance_transaction` zaraz po płatności może nic nie zwrócić (`/payments/payment-intents/asynchronous-capture`). **Wniosek: prowizji NIE da się wiarygodnie odczytać w chwili księgowania — trzeba ją doczytać.**

### Jak doczytujemy [ZAŁ]
1. Zaraz po zaksięgowaniu, w tle (bez wstrzymywania odpowiedzi na webhook): `retrievePaymentIntent(pi)` z rozwinięciem; jest transakcja salda → zapis `PaymentFee`.
2. Zdarzenie `charge.updated`: gdy `balance_transaction` jest ustawione, wpłata jest nasza (`payment_intent` → `Payment.externalId`) i nie ma jeszcze wiersza `charge` → `retrieveBalanceTransaction(id)` → zapis. Każde inne `charge.updated` → 200, `ignored`.
3. Siatka bezpieczeństwa: co godzinę (ten sam wzorzec licznika co przypomnienia o ratach w `PaymentPlanService`) — wpłaty Stripe `PAID` / `REFUNDED` starsze niż 15 min bez wiersza `charge`, najwyżej 20 na przebieg; po 48 h bez skutku alert do organizatora. Do tego przycisk „Odśwież prowizję” przy wpłacie.
4. Zwroty: po `DONE` z `refund.balance_transaction` w odpowiedzi → od razu `retrieveBalanceTransaction`; gdy puste — z `refund.updated` albo z przebiegu godzinowego.
5. Spory: `charge.dispute.funds_withdrawn` / `funds_reinstated` niosą listę transakcji salda sporu **[ZAŁ]** → wiersze `dispute`.

### Model danych — nowa tabela `PaymentFee` (rekomendacja) [ZAŁ]
```prisma
/// Ruch na saldzie operatora powiązany z wpłatą: prowizja i netto wpłaty, zwrotu, sporu.
/// Jeden wiersz = jedna transakcja salda Stripe. Bez relacji — tabela w pełni addytywna.
model PaymentFee {
  id                   String    @id @default(cuid())
  paymentId            String
  registrationId       String
  refundId             String?   // PaymentRefund.id dla kind = 'refund'
  provider             String    // 'stripe'
  kind                 String    // 'charge' | 'refund' | 'dispute' | 'dispute_reversal' | 'adjustment'
  balanceTransactionId String    @unique   // txn_… — idempotencja zapisu
  chargeCurrency       String    // waluta obciążenia (PLN / EUR / USD)
  chargeAmount         Decimal   @db.Decimal(12, 2)   // kwota w walucie obciążenia; zwrot / spór ujemne
  settlementCurrency   String    // waluta salda Stripe
  gross                Decimal   @db.Decimal(12, 2)   // balance_transaction.amount
  fee                  Decimal   @db.Decimal(12, 2)   // balance_transaction.fee
  net                  Decimal   @db.Decimal(12, 2)   // balance_transaction.net
  exchangeRate         Decimal?  @db.Decimal(18, 8)   // null, gdy waluty równe
  feeDetails           Json?     // [{ amount, currency, type, description }]
  reportingCategory    String?
  availableOn          DateTime?
  testMode             Boolean   @default(false)
  occurredAt           DateTime  // balance_transaction.created
  createdAt            DateTime  @default(now())
  @@index([paymentId])
  @@index([registrationId])
  @@index([provider, occurredAt])
}
```
Dlaczego osobna tabela, a nie pola na `Payment`:
1. jedna wpłata ma WIELE ruchów na saldzie (wpłata, każdy zwrot częściowy, spór, cofnięcie sporu) — para pól `fee` / `net` nie pomieści historii, a CSV dla księgowości potrzebuje każdego ruchu osobno, z własną datą i kursem;
2. kwoty są w walucie ROZLICZENIA, która może być inna niż waluta wpłaty — mieszanie ich w `Payment` (gdzie `amount` jest w walucie zgłoszenia) prosiłoby się o błędne sumy w `paidMap`;
3. `balanceTransactionId @unique` daje idempotencję zapisu od pierwszego dnia (nowa tabela, więc unikalność jest bezpieczna dla `db push`);
4. `Payment` czyta Personal OS i kilkanaście miejsc sumujących — tabela obok niczego tam nie zmienia (ten sam powód, dla którego powstały `OnlinePayment` i `PaymentRefund`).
Wariant odrzucony: `Payment.feeAmount`, `netAmount`, `settlementCurrency`, `exchangeRate` — prostszy odczyt, ale zwroty i spory wymagałyby i tak drugiego miejsca.

### Wpływ zwrotów na prowizję [DOK + ZAŁ]
Stripe nie oddaje prowizji z pierwotnej transakcji; zwrot ma własną transakcję salda (kwota ujemna, zwykle bez nowej prowizji — do potwierdzenia w sandboxie). Dlatego:
- „Prowizja” wpłaty = suma `fee` wszystkich jej ruchów (wpłata + zwroty + spory);
- „Netto” wpłaty = suma `net` wszystkich jej ruchów. Po pełnym zwrocie netto jest UJEMNE o wysokość prowizji — i tak ma być pokazane (to realny koszt organizatora).
- Zwrot płatności przewalutowanej: transakcja salda zwrotu ma własny kurs; różnica kursowa wychodzi w netto (dokumentacja opisuje stały kurs tylko dla Adaptive Pricing, którego nie używamy).

### „Płatności” — pojedyncza wpłata
Pod wpłatą Stripe wiersz: `Prowizja Stripe: 6,53 zł · Netto: 318,47 zł` (waluta rozliczenia). Gdy waluta rozliczenia ≠ waluta wpłaty: `Wpłata 125,00 EUR → rozliczono 531,25 zł (kurs 4,2500) · Prowizja 18,90 zł · Netto 512,35 zł`. Brak danych: `Prowizja: czeka na dane Stripe` + „Odśwież prowizję”. Po zwrotach: `Netto po zwrotach: …`. Podpowiedź z rozbiciem `feeDetails`.

### Kafle na event — per waluta
Sekcja „Online — prowizje i netto” na górze „Płatności” (i w sekcji „Pieniądze” dashboardu eventu): osobny kafel dla każdej waluty WPŁATY, bez sumowania między walutami:

| Waluta wpłat | Operator | Wpłaty brutto | Zwroty | Prowizje | Netto | Bez danych |
|---|---|---|---|---|---|---|
| PLN | Stripe | 12 400,00 zł (31) | −650,00 zł (2) | 201,14 zł | 11 548,86 zł | 0 |
| PLN | Tpay | 48 200,00 zł (112) | −1 300,00 zł (3) | — | — | — |
| EUR | Stripe | 3 750,00 € (9) | 0 | 468,20 zł | 15 469,30 zł (rozliczone w PLN) | 1 |
| USD | Stripe | 900,00 $ (2) | 0 | 28,10 $ | 871,90 $ | 0 |

Zasady: brutto i zwroty w walucie wpłaty; prowizje i netto w walucie rozliczenia (gdy inna — dopisek); wpłaty testowe osobno (jak dziś na dashboardzie); „Bez danych” = wpłaty, dla których prowizja jeszcze nie spłynęła — kafel NIE udaje wtedy pełnej sumy. Źródło: `GET /admin/instances/:id/payments-ledger` (`totals[]` + `rows[]`).

### CSV dla księgowości
Przycisk „Eksport dla księgowości (CSV)” w „Płatnościach” (zakres dat, domyślnie cały event). Format jak `app/src/lib/registrationsExport.ts` **[KOD]**: BOM UTF-8, średnik, CRLF, apostrof przed tekstem wyglądającym jak formuła; liczby z przecinkiem dziesiętnym. Jeden wiersz = jeden ruch (wpłata, zwrot, spór, korekta), także przelewy, gotówka i Tpay (z pustymi kolumnami prowizji). Kolumny:

| # | Kolumna | Opis |
|---|---|---|
| 1 | Data operacji | dzień w czasie polskim (wpłata: data zaksięgowania; zwrot: data zwrotu) |
| 2 | Godzina | czas polski |
| 3 | Rodzaj | wpłata / zwrot / spór / cofnięcie sporu / korekta |
| 4 | Kanał | Stripe / Tpay / przelew / przelew z wyciągu / gotówka / wpis ręczny |
| 5 | Event | tytuł PL |
| 6 | Nr zgłoszenia | `Registration.id` |
| 7 | Zgłaszający | imię i nazwisko |
| 8 | Kraj | kod kraju zamieszkania |
| 9 | Waluta | waluta wpłaty |
| 10 | Kwota brutto | w walucie wpłaty; zwroty i spory ujemne |
| 11 | Waluta rozliczenia | waluta salda operatora (puste poza Stripe) |
| 12 | Kwota rozliczona | `gross` |
| 13 | Kurs | `exchangeRate` (puste, gdy waluty równe) |
| 14 | Prowizja | `fee` w walucie rozliczenia |
| 15 | Netto | `net` w walucie rozliczenia |
| 16 | Rozbicie prowizji | `typ: kwota` z `feeDetails`, po przecinku |
| 17 | Dostępne na saldzie od | `availableOn` |
| 18 | Id płatności operatora | `pi_…` / tytuł `TR-…` |
| 19 | Id zwrotu operatora | `re_…` |
| 20 | Id transakcji salda | `txn_…` |
| 21 | Id wpłaty w systemie | `Payment.id` |
| 22 | Powód zwrotu | z `PaymentRefund.reason` |
| 23 | Zlecił(a) | e-mail admina / „panel Stripe” |
| 24 | Test | TAK dla transakcji testowych (domyślnie pomijane; pole wyboru „z testowymi”) |
| 25 | Uwagi | „kwota inna niż oczekiwana”, „waluta inna niż zgłoszenia”, „spór”, „prowizja: brak danych” |

Zwrot w toku / do wyjaśnienia nie trafia do pliku jako ruch — jest w kolumnie „Uwagi” wpłaty. Wypłat (payouts) nie eksportujemy (decyzja 6).

### Prowizja Tpay — nie da się analogicznie
Powiadomienie Tpay ma pola `tr_amount`, `tr_paid`, `tr_currency`, `tr_status` i podobne — bez prowizji (lista pól: `docs/20-plan-wdrozenie-tpay.md` §1 **[KOD / dokument 20]**), a odpowiedź utworzenia transakcji, którą czytamy (`transactionId`, `title`, `transactionPaymentUrl`), też jej nie zawiera **[KOD]**. Pełny schemat `GET /transactions/{id}` był w planie 20 niepotwierdzony. **Dla Tpay kolumny prowizji i netto zostają PUSTE („—”)**, z dopiskiem w kaflu: „prowizja Tpay wg faktur / raportów z panelu Tpay”. Gdyby okazało się, że API Tpay oddaje prowizję — `PaymentFee.provider = 'tpay'` jest na to gotowe.

## 4. Zmienne środowiskowe (wartości WYŁĄCZNIE w panelu Render; w `render.yaml` wszystkie `sync: false`)

| Nazwa | Tajna | Opis |
|---|---|---|
| `PAYMENTS_MODE` | nie | lista po przecinku: `mock` (albo puste) \| `tpay` \| `stripe` \| `tpay,stripe`. Zgodność wstecz: dotychczasowe `tpay` działa bez zmian; nieznane słowa są pomijane; `mock` razem z innymi = tylko `mock` (awaryjne wyłączenie jednym słowem) |
| `STRIPE_ENV` | nie | `test` (domyślnie; literówka nie przełączy na produkcję) \| `live` |
| `STRIPE_SECRET_KEY` | TAK | klucz ograniczony `rk_test_…` / `rk_live_…` (zalecany) albo pełny `sk_…` |
| `STRIPE_WEBHOOK_SECRET` | TAK | sekret podpisu punktu końcowego `whsec_…` — INNY dla sandboxa i dla trybu produkcyjnego |
| `API_PUBLIC_URL` | nie | już istnieje; z niego adres `<API>/payments/webhook/stripe` pokazywany w Ustawieniach |
| `STRIPE_API_VERSION` | nie | opcjonalnie; domyślnie wersja przypięta w kodzie (`2026-11-18.endive`) |
| `STRIPE_DESCRIPTOR_SUFFIX` | nie | opcjonalnie; sufiks opisu na wyciągu (domyślnie `EVENT REG`); walidowany: 2–10 znaków, litery łacińskie / cyfry / spacja, co najmniej jedna litera |

Wpisy do `render.yaml` (obok bloku Tpay; komentarz przy `PAYMENTS_MODE` do aktualizacji):
```yaml
      - key: STRIPE_ENV                # 'test' (domyślnie) | 'live'
        sync: false
      - key: STRIPE_SECRET_KEY         # klucz OGRANICZONY rk_test_… / rk_live_… (uprawnienia: docs/21, sekcja 4)
        sync: false
      - key: STRIPE_WEBHOOK_SECRET     # whsec_… punktu końcowego <API>/payments/webhook/stripe (inny w sandboxie, inny na produkcji)
        sync: false
      - key: STRIPE_API_VERSION        # opcjonalnie; domyślnie wersja przypięta w kodzie
        sync: false
      - key: STRIPE_DESCRIPTOR_SUFFIX  # opcjonalnie; sufiks opisu na wyciągu karty (2–10 znaków łacińskich)
        sync: false
```

### Ochrona przed pomyleniem kluczy testowych z produkcyjnymi
1. `stripeConfig()` porównuje PREFIKS klucza ze `STRIPE_ENV`: `test` ↔ `sk_test_` / `rk_test_`; `live` ↔ `sk_live_` / `rk_live_`. Niezgodność → `ready = false`, brak Stripe w `GET /payments/config`, czerwony komunikat w Ustawieniach („klucz testowy przy STRIPE_ENV=live” albo odwrotnie). Do odpowiedzi API trafia tylko rodzaj prefiksu — nigdy wartość ani końcówka klucza.
2. `STRIPE_WEBHOOK_SECRET` musi zaczynać się od `whsec_` (inaczej `missing`).
3. Każda odpowiedź `createCheckoutSession` i każde zdarzenie: `livemode === (STRIPE_ENV === 'live')`; inaczej odrzucenie (sekcje 2 i 5).
4. **Odpowiednik `TPAY_ALLOW_TEST_MODE`:** w Stripe nie ma „trybu testowego konta produkcyjnego” — sandbox to osobne klucze i osobny sekret webhooka, więc samym przełącznikiem jest `STRIPE_ENV=test` z kluczami sandboxa. Skutek ten sam co przy Tpay: testowe wpłaty są księgowane ze znacznikiem TEST i POTWIERDZAJĄ zgłoszenia. Dlatego: kafel w Ustawieniach pokazuje czerwone ostrzeżenie, gdy `STRIPE_ENV=test`, a Stripe jest włączony; `OnlinePaymentWarning` w edycji eventu ostrzega przy zaznaczaniu „Płatność online”; testy tylko na ukrytym evencie testowym. Osobnej flagi „pozwól na testowe na produkcji” nie dodajemy — jedno środowisko naraz, bez stanu pośredniego.
5. Tpay i Stripe mają niezależne środowiska (`TPAY_ENV`, `STRIPE_ENV`) — można testować Stripe w sandboxie przy produkcyjnym Tpay; ostrzeżenie o „testowych wpłatach potwierdzających zgłoszenia” dotyczy wtedy karty.

### Klucz ograniczony — minimalne uprawnienia [ZAŁ co do nazw pozycji w panelu]
Zasada z dokumentacji: `GET` wymaga uprawnienia „Read”, `POST` — „Write”; „Write” zawiera „Read”; brak uprawnienia → błąd uprawnień z nazwą brakującej pozycji w treści (`/keys/restricted-api-keys`). Nasze wywołania i odpowiadające im uprawnienia:

| Wywołanie | Uprawnienie |
|---|---|
| `POST /v1/checkout/sessions`, `GET /v1/checkout/sessions/{id}`, `POST …/expire` | Checkout Sessions: Write |
| `GET /v1/payment_intents/{id}` (z rozwinięciem `latest_charge.balance_transaction`) | PaymentIntents: Read; Charges: Read; Balance transactions: Read |
| `POST /v1/refunds`, `GET /v1/refunds` | Refunds: Write (w panelu może to być wspólna pozycja „Charges and Refunds”) |
| `GET /v1/balance_transactions/{id}` | Balance transactions (albo „Balance”): Read |
Wszystko inne: None — w szczególności Payouts, Transfers, Top-ups, Customers, Webhook Endpoints, API keys, Connect, Issuing, Disputes (spory czytamy wyłącznie ze zdarzeń). Dokładne nazwy pozycji ustalić w sandboxie metodą z dokumentacji: klucz z powyższymi uprawnieniami → pełny przebieg testów → Developers ▸ API keys ▸ ⋯ ▸ „View request logs” → dodać to, co dało 403, usunąć nieużyte. Klucz produkcyjny tworzyć dopiero z listy sprawdzonej w sandboxie.

## 5. Bezpieczeństwo

### Weryfikacja podpisu — krok po kroku [DOK `/webhooks`, sekcja „Verify manually”]
1. Surowe ciało (`req.rawBody`, dokładnie odebrane bajty) i nagłówek `Stripe-Signature` obecne; ciało nie większe niż 1 MB.
2. Nagłówek rozbić po `,`, każdy element po PIERWSZYM `=`. Zachować `t` i WSZYSTKIE `v1`; wszystko inne pominąć (`v0` — fałszywy podpis sandboxa; `secret`, `destination`, `payload` — dane diagnostyczne nieobjęte podpisem; wpisy nieznane). Nie zakładać liczby ani kolejności wpisów.
3. `t` to liczba całkowita dodatnia (sekundy epoki).
4. `signed_payload = t + "." + surowe ciało` (bez żadnego formatowania ciała).
5. `oczekiwany = HMAC-SHA256(klucz = sekret punktu końcowego, wiadomość = signed_payload)` w zapisie szesnastkowym (`createHmac('sha256', secret).update(...).digest('hex')`). Sekret używany w całości, jako tekst **[ZAŁ: razem z prefiksem `whsec_`, bez dekodowania — tak jak robią biblioteki Stripe]**.
6. Porównanie w stałym czasie z KAŻDYM `v1` (`timingSafeEqual` na buforach równej długości; inna długość = niezgodny). Wystarczy jeden zgodny (rotacja sekretu: do 7 dni dwa aktywne sekrety, po jednym podpisie na sekret).
7. Dopiero po zgodnym podpisie: tolerancja czasu `|teraz − t| ≤ 300 s` (5 minut — wartość domyślna bibliotek Stripe; nigdy 0). Każde ponowione dostarczenie ma nowy `t` i nowy podpis, więc tolerancja nie odrzuca ponowień.
8. Dopiero potem `JSON.parse` ciała; wymagane `id`, `type`, `data.object`.
9. `event.livemode` zgodne ze `STRIPE_ENV`.
Brak filtrowania po adresach IP (Stripe publikuje listę adresów — `docs.stripe.com/ips` — ale Render nie daje nam zapory; podpis wystarcza, tak jak przy Tpay).

### Odpowiedzi HTTP webhooka [DOK: sukces = 2xx; każda inna odpowiedź, przekierowanie i przekroczenie czasu = porażka i ponowienie]
| Sytuacja | Odpowiedź | Skutek |
|---|---|---|
| zaksięgowane / już zaksięgowane / zdarzenie pominięte świadomie (obcy obiekt, nieobsługiwany typ, `payment_intent.succeeded`) | 200 `{"received":true}` | Stripe nie ponawia |
| zły albo brakujący podpis, zły nagłówek, czas poza tolerancją, zły JSON | 400 | Stripe ponowi (prawdziwe zdarzenie przejdzie przy ponowieniu; fałszywe i tak nic nie zmienia) |
| Stripe nieskonfigurowany (`ready = false`) | 503 | ponowienia do 3 dni — czas na poprawienie zmiennych |
| `livemode` niezgodne przy POPRAWNYM podpisie | 200 + log + alert do organizatora | nie ponawiać: konfiguracja jest pomylona i ponowienia niczego nie naprawią |
| błąd bazy / wyjątek w trakcie księgowania | 500 | Stripe ponowi; księgowanie jest idempotentne |
Nigdy 3xx (Stripe traktuje przekierowanie jak błąd). Odpowiadać szybko: księgowanie to kilka zapytań do bazy; maile i doczytanie prowizji idą PO odpowiedzi (bez `await`, z własnym `catch`), bo Checkout czeka na naszą odpowiedź do 10 s, zanim odeśle gościa.

### Czego nie logujemy i nie zapisujemy
Klucza, sekretu webhooka, nagłówka `Stripe-Signature`, nagłówka `Authorization`, surowego ciała zdarzenia, treści odpowiedzi API, e-maila i nazwiska płatnika, adresu rozliczeniowego, danych karty (`payment_method_details`, ostatnie cyfry, kraj karty, odcisk). Do `raw` trafiają tylko: identyfikatory (`evt_`, `cs_`, `pi_`, `re_`, `txn_`), kwoty, waluta, statusy, kody błędów. W logach: nasz identyfikator próby / zgłoszenia, typ zdarzenia, stały kod powodu. Numer karty nigdy nie przechodzi przez nasz serwer ani front (strona płatności jest u Stripe).

### Kwota, waluta, tożsamość
- Kwotę i walutę liczy serwer; z przeglądarki przychodzi tylko `mode`, ewentualnie `amount` (sprawdzane względem granic) i `provider`.
- Przy księgowaniu: `amount_total` i `currency` sesji porównane z próbą; `session.id` z `externalId` próby; `livemode` ze środowiskiem.
- Przekierowanie tylko na `https://checkout.stripe.com/…`.
- Parametry `?pay=return` / `?pay=cancel` służą wyłącznie do banera; stan pochodzi z API. `pay/refresh` nie przyjmuje identyfikatora sesji z przeglądarki.
- Limit prób: 12 nowych prób na zgłoszenie na dobę (wspólny), `pay/refresh` 1 na 10 s; dokumentacja zaleca chronić punkt tworzenia sesji przed nadużyciem — tu chroni go token zgłoszenia i limit.
- Zwroty: tylko JWT pełnego admina (jak dziś); klucz idempotencji per wiersz zwrotu; blokada `lockKey`.

### Zmiana waluty zgłoszenia między utworzeniem sesji a zapłatą
1. Próba zapamiętuje walutę; sesja Stripe jest w tej walucie i nie da się jej zmienić.
2. Każda operacja zmieniająca `Registration.currency` (zmiana kraju przez admina, edycja zgłoszenia) wygasza otwarte próby online tego zgłoszenia: `expireSession` dla prób Stripe `PENDING`, status `EXPIRED` (Tpay: tylko status — nie ma czym anulować). Dzieje się to PRZED zapisem nowej waluty; błąd wygaszenia nie blokuje zmiany, ale daje ostrzeżenie w odpowiedzi.
3. Zmiana waluty zgłoszenia, które ma już zaksięgowane wpłaty w starej walucie — do zablokowania w ramach wielowalutowości (wymaganie, sekcja 9); bez tego „Wpłacono” mieszałoby waluty.
4. Gdyby mimo wszystko przyszła wpłata w walucie innej niż bieżąca waluta zgłoszenia: księgowanie ze znacznikiem, poza sumą, alert (sekcja 2, krok 7).
5. Zmiana KWOTY zgłoszenia między sesją a zapłatą nie jest problemem: zasada jak w Tpay — księgujemy faktyczny wpływ, nadpłata jest widoczna w panelu (`OVERPAID`).

## 6. Frontend

### Lejek — krok płatności (`SummaryScreen.tsx`, `PublicFunnel.tsx`)
- `PublicFunnel` czyta `GET /payments/config` i liczy `onlineProvidersFor(kraj z kroku „Dane”, język, providers, waluta zgłoszenia)`; dziś jedna karta „Płatność online” pojawia się, gdy wynik to `tpay` **[KOD]**. Po zmianie: metoda `ONLINE` eventu rozwija się w 0, 1 albo 2 kafle, w kolejności z `onlineProvidersFor`, a pod nimi dotychczasowe metody (przelew, gotówka, zaliczka u lidera) bez zmian.
- Układ dla gościa z Polski (PLN): `[ BLIK · szybki przelew (Tpay) ]  [ Karta (Stripe) ]  [ Przelew na konto ]`. Dla pozostałych: `[ Karta (Stripe) ]  [ Przelew na konto ]`. Na telefonie kafle jeden pod drugim.
- Wybór zapisuje się w stanie lejka jako `onlineProvider`; `paymentMethod` zgłoszenia zostaje `ONLINE` (kontrakt bez zmian). Po `POST /registrations` lejek woła `startManagedPayment(token, { mode: 'due', provider })` i przekierowuje (jak dziś dla Tpay). Niepowodzenie → ekran sukcesu z przyciskami płatności (zgłoszenie nie idzie drugi raz) — jak dziś.
- Przycisk: „Zapłać kartą {kwota}” / „Zapłać teraz {kwota}” (kwota wymagana teraz, w walucie zgłoszenia, przez `formatMoney`).
- Zmiana kraju w kroku „Dane” zmienia walutę (wielowalutowość) → lista kafli przelicza się; jeśli wybrany dostawca zniknął, wybór wraca do pierwszej dostępnej metody.

### Teksty (klucze w `app/src/locales/{pl,en,it,ko,zh}.json`; KO / ZH / IT do przejrzenia przez osobę znającą język)
| Klucz | PL | EN | IT | KO | ZH |
|---|---|---|---|---|---|
| `pay.method.card` | Karta (Stripe) | Card (Stripe) | Carta (Stripe) | 카드 (Stripe) | 银行卡 (Stripe) |
| `pay.method.card_hint` | Visa, Mastercard, Apple Pay, Google Pay | Visa, Mastercard, Apple Pay, Google Pay | Visa, Mastercard, Apple Pay, Google Pay | Visa, Mastercard, Apple Pay, Google Pay | Visa、Mastercard、Apple Pay、Google Pay |
| `pay.method.tpay` | BLIK · szybki przelew (Tpay) | BLIK · fast bank transfer (Tpay) | BLIK · bonifico rapido (Tpay) | BLIK · 빠른 계좌이체 (Tpay) | BLIK · 快速银行转账 (Tpay) |
| `pay.method.transfer` | Przelew na konto | Bank transfer | Bonifico bancario | 계좌이체 | 银行转账 |
| `pay.card.cta` | Zapłać kartą {{amount}} | Pay by card {{amount}} | Paga con carta {{amount}} | 카드로 결제 {{amount}} | 银行卡支付 {{amount}} |
| `pay.card.operator` | Płatność kartą obsługuje Stripe. Dane karty podajesz na stronie Stripe — my ich nie widzimy. | Card payments are handled by Stripe. You enter your card details on Stripe’s page — we never see them. | I pagamenti con carta sono gestiti da Stripe. Inserisci i dati della carta sulla pagina di Stripe: noi non li vediamo. | 카드 결제는 Stripe에서 처리합니다. 카드 정보는 Stripe 페이지에 입력하며, 저희는 볼 수 없습니다. | 银行卡支付由 Stripe 处理。卡片信息在 Stripe 页面填写，我们无法看到。 |
| `pay.card.currency_note` | Kwota zostanie pobrana w {{currency}}. Jeśli Twoja karta jest w innej walucie, bank może doliczyć opłatę za przewalutowanie. | You will be charged in {{currency}}. If your card uses another currency, your bank may add a conversion fee. | L’importo sarà addebitato in {{currency}}. Se la tua carta è in un’altra valuta, la banca potrebbe applicare una commissione di cambio. | 결제는 {{currency}}로 청구됩니다. 카드 통화가 다르면 은행에서 환전 수수료를 부과할 수 있습니다. | 将以{{currency}}扣款。如果您的银行卡使用其他货币，银行可能收取货币转换费。 |
| `pay.return.checking` | Sprawdzamy płatność… | Checking your payment… | Stiamo verificando il pagamento… | 결제를 확인하고 있습니다… | 正在确认付款… |
| `pay.return.cancelled` | Płatność nie została dokończona. Możesz spróbować ponownie albo wybrać inny sposób. | The payment was not completed. You can try again or choose another method. | Il pagamento non è stato completato. Puoi riprovare o scegliere un altro metodo. | 결제가 완료되지 않았습니다. 다시 시도하거나 다른 방법을 선택할 수 있습니다. | 付款未完成。您可以重试或选择其他方式。 |
| `pay.return.slow` | Potwierdzenie jeszcze do nas nie dotarło. Jeśli pieniądze zostały pobrane, wpłata pojawi się tu w ciągu kilku minut — nie płać drugi raz. | We have not received the confirmation yet. If you were charged, the payment will appear here within a few minutes — please do not pay again. | Non abbiamo ancora ricevuto la conferma. Se l’importo è stato addebitato, il pagamento apparirà qui entro pochi minuti: non pagare di nuovo. | 아직 확인이 도착하지 않았습니다. 결제가 청구되었다면 몇 분 안에 여기에 표시됩니다. 다시 결제하지 마세요. | 我们尚未收到确认。如果已扣款，付款将在几分钟内显示在此处，请勿重复付款。 |
| `pay.min_provider` | Tak małą kwotę prosimy wpłacić przelewem. | Please pay such a small amount by bank transfer. | Per un importo così piccolo usa il bonifico. | 이처럼 적은 금액은 계좌이체로 납부해 주세요. | 金额过小，请通过银行转账支付。 |
Uwaga o opłacie banku (`pay.card.currency_note`) nie narusza decyzji 3: my nic nie doliczamy, informujemy tylko o możliwej opłacie banku gościa (dokumentacja: przy walucie obciążenia innej niż waluta karty bank klienta może pobrać opłatę — `/currencies`).

### Strona gościa `/z/:token` (`ManagePayments.tsx`)
- Sekcja „Płatności” bez zmian w układzie (harmonogram, wpłacono, pozostało, lista wpłat, zwroty). Blok płatności online: gdy `online.providers` ma dwa elementy — przełącznik sposobu (dwa kafle jak w lejku) NAD przyciskami „Zapłać teraz” / „Zapłać całość” / „Inna kwota”; gdy jeden — sam podpis operatora. Ostatni wybór pamiętany w `sessionStorage`.
- „Inna kwota”: minimum = większa z wartości (wymagana teraz, `online.min[provider]`).
- Lista wpłat: przy wpłacie online dopisek operatora („Karta (Stripe)” / „Tpay”).
- Powroty: `?pay=return` → baner „Sprawdzamy płatność…”, wywołanie `pay/refresh` (raz od razu, potem co 5 s do 60 s na przemian z odczytem stanu), sukces → „Otrzymaliśmy wpłatę”; po 60 s → `pay.return.slow`. `?pay=cancel` (nowy — Stripe) i `?pay=error` (zostaje — Tpay) → `pay.return.cancelled` + przyciski płatności. Parametr usuwany z adresu po pokazaniu banera (`history.replaceState`), jak dziś.
- `SuccessScreen.tsx`: stan `redirecting` z nazwą operatora („Przekierowujemy do Stripe…”).

### Maile
- „Otrzymaliśmy wpłatę” i „Zwróciliśmy wpłatę”: bez zmian w treści poza walutą (już przez `formatMoney`) i identyfikatorem transakcji (`pi_…` zamiast `TR-…`; etykieta „Nr płatności”).
- Przypomnienia o ratach: przycisk „Zapłać online” gdy `onlineProvidersFor(...)` niepuste (dziś: `=== 'tpay'` **[KOD]**); link prowadzi na `/z/<token>#platnosci` — wybór sposobu jest na stronie (mail nie tworzy płatności i nie zna wyboru). Dla gości spoza Polski to NOWOŚĆ: dotąd dostawali tylko dane przelewu.
- Potwierdzenie zgłoszenia: zdanie o możliwości zapłaty kartą na stronie zgłoszenia, gdy Stripe dostępny.
- Alerty do organizatora (`sendOnlinePaymentAlert`): w temacie i treści nazwa operatora (dziś „Tpay” na sztywno); nowe powody: `CURRENCY_CHANGED`, `REFUND_FAILED`, `DISPUTE_OPENED`, `DISPUTE_CLOSED`, `LIVEMODE_MISMATCH`, `FEE_MISSING`, `UNKNOWN_ATTEMPT`.

### Panel admina
- **„Płatności”** (`PaymentsScreen.tsx`): źródło „online (Stripe) · pi_…”; kolumna „Metoda”: „Stripe”, „Stripe + przelew”, „Tpay + Stripe” (słownik `ONLINE_OPERATORS` już ma Stripe **[KOD]**); znaczniki TEST, rozbieżność kwoty, „WALUTA INNA NIŻ ZGŁOSZENIA”, „SPÓR…”; wiersz prowizji i netto; „Odśwież prowizję”; przycisk „Zwróć” dla Tpay i Stripe; okno zwrotu z nazwą operatora i walutą wpłaty (dziś „Zwrot wpłaty Tpay”, `zl()`); przy zwrocie „do wyjaśnienia” Stripe dodatkowy przycisk „Sprawdź w Stripe”; zwrot zlecony w panelu Stripe opisany „zlecony w panelu Stripe”; kafle per waluta; „Eksport dla księgowości (CSV)”; „Usuń wpłatę testową” także dla Stripe.
- **Ustawienia ▸ „Płatności online”** (`OnlinePaymentsSettings.tsx`): dwa bloki — Tpay (jak dziś) i Stripe: włączony tak / nie (z `PAYMENTS_MODE`), środowisko (`test` / `live`), stan („gotowe — karta dla wszystkich gości w PLN / EUR / USD” / „niepełna konfiguracja: brakuje …” / „klucz nie pasuje do środowiska”), rodzaj klucza („ograniczony” — zielono; „pełny (sk_)” — żółto z zaleceniem zamiany), `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` / `API_PUBLIC_URL`: ustawione / brak, adres webhooka do skopiowania, lista zdarzeń do zaznaczenia w Stripe (do skopiowania), wersja API, czerwone ostrzeżenie przy `STRIPE_ENV=test`.
- **Edycja eventu** (`OnlinePaymentWarning.tsx`): dziś ostrzega „Tpay nieskonfigurowany” i „waluta ≠ PLN” **[KOD]**. Po zmianie, przy zaznaczonym „Płatność online”: (a) żaden dostawca niegotowy → „goście nie zobaczą płatności online”; (b) tylko Tpay → „kartą nie zapłaci nikt; goście spoza Polski nie zobaczą płatności online”; (c) tylko Stripe → „BLIK niedostępny; wszyscy płacą kartą”; (d) event ma cennik w walucie, której żaden dostawca nie obsługuje; (e) Stripe w środowisku testowym → „wpłaty testowe potwierdzają zgłoszenia”. Etykieta pola wyboru: „Płatność online — BLIK · szybki przelew (Tpay) i karta (Stripe)”. Osobnego przełącznika „Stripe tak / nie per event” NIE robimy **[ZAŁ]**: `paymentMethods: ONLINE` włącza wszystkie skonfigurowane kanały online.
- **Dashboard eventu**: `byProvider` już rozróżnia operatorów **[KOD]**; dodać podział na waluty (wymaganie wspólne z wielowalutowością).
- **„Pomoc”** (`helpContent.ts`, `HELP_UPDATED`): nowe artykuły „Stripe — konfiguracja i tryb testowy”, „Prowizje i eksport dla księgowości”, „Spór (chargeback) — co robić”, „Zwrot zlecony w panelu Stripe”; poprawki w artykułach o zwrotach i liście kontrolnej przed startem zapisów.

## 7. Przypadki brzegowe

| Sytuacja | Zachowanie |
|---|---|
| kwota sesji ≠ kwota próby (waluta zgodna) | księgujemy faktyczną kwotę, znacznik rozbieżności, mail do organizatora |
| waluta sesji ≠ waluta próby | nie księgujemy automatycznie, mail do organizatora, odpowiedź 200 |
| sesja wygasła bez zapłaty (`checkout.session.expired` albo 24 h) | próba `EXPIRED`; gość płaci ponownie (nowa sesja) |
| gość wraca z `?pay=return`, a zdarzenie jeszcze nie doszło (uśpione API, opóźnienie) | `pay/refresh` czyta sesję i księguje tą samą funkcją; ponowione zdarzenie trafia w „już zaksięgowane” |
| dwie sesje opłacone (dwie karty przeglądarki, Tpay i Stripe naraz) | obie zaksięgowane, alert `OVERPAID`, nadpłata widoczna w panelu; organizator zwraca jedną z panelu |
| to samo zdarzenie dostarczone dwa razy / `completed` i `async_payment_succeeded` dla tej samej sesji | jedna wpłata (`StripeEvent` + zajęcie próby) |
| zdarzenia w złej kolejności (`charge.updated` przed `checkout.session.completed`; `refund.created` przed zaksięgowaniem wpłaty) | gdy obiekt ma nasze metadane (`icpe_attempt` na płatności — do potwierdzenia, że obciążenie je dziedziczy, sekcja 11) albo jego `payment_intent` jest zapisany w naszej próbie, a wpłaty jeszcze nie ma: 500 przez pierwsze 10 min od `event.created` (Stripe ponowi), potem 200 + alert — żeby nie zgubić prowizji ani zwrotu przez kolejność; obiekt bez żadnego powiązania z nami → 200, pominięty |
| zgłoszenie anulowane, a wpłata przyszła | księgujemy, alert `CANCELLED_REGISTRATION` (jak Tpay); przy anulowaniu zgłoszenia wygaszamy otwarte sesje Stripe (`expireSession`) |
| zwrot częściowy z panelu | wiersz `PaymentRefund` `DONE`, „Wpłacono” pomniejszone, wpłata zostaje `PAID`; wiersz `PaymentFee` zwrotu |
| zwrot pełny z panelu | jw. + `Payment.status = REFUNDED`, próba `REFUNDED` |
| zwrot (pełny / częściowy) zlecony w panelu Stripe | `refund.created` → wiersz `DONE` ze źródłem „panel Stripe”, mail do organizatora (w Tpay system się o tym nie dowiadywał — tu tak) |
| zwrot przyjęty, potem nieudany / anulowany po stronie Stripe (`refund.failed`) | zwrot → `FAILED`, wpłata wraca do `PAID`, mail „pieniądze nie wróciły do gościa” |
| zwrot `pending` (brak środków na saldzie Stripe) | `DONE` z dopiskiem; po 45 dniach Stripe sam oznaczy `failed` → wiersz wyżej |
| odpowiedź na zlecenie zwrotu niejednoznaczna (czas, 5xx) | `UNCERTAIN`, bez ponowienia; rozstrzyga `refund.created` albo „Sprawdź w Stripe” |
| spór otwarty | znacznik „SPÓR”, mail do organizatora, „Zwróć” wyłączone; sumy bez zmian |
| spór przegrany / wygrany | znacznik, mail; przegrany rozlicza organizator ręcznie; ruchy sporu w CSV |
| zdarzenie testowe na produkcji (`livemode: false` przy `STRIPE_ENV=live`) | zwykle odpada już na podpisie (inny sekret) → 400; przy zgodnym podpisie → 200, bez księgowania, alert |
| zdarzenie produkcyjne przy `STRIPE_ENV=test` | symetrycznie |
| zmiana waluty zgłoszenia przy otwartej sesji | sesja wygaszana przed zmianą; gdyby wpłata mimo to przyszła — księgowana poza sumą + alert |
| 3-D Secure porzucone / nieudane | brak zdarzenia sukcesu; sesja zostaje otwarta (gość może spróbować inną kartą na tej samej stronie) do `expires_at`; próba `PENDING` → `EXPIRED` |
| płatność odrzucona (brak środków, odmowa banku) | Stripe pokazuje błąd na swojej stronie i pozwala podać inną kartę; u nas nic się nie dzieje, dopóki nie ma `paid` |
| gość klika „wstecz” na stronie Stripe | powrót na `?pay=cancel`, baner, przyciski płatności; świeża sesja na tę samą kwotę jest używana ponownie |
| pozostała kwota mniejsza niż minimum Stripe (np. 1,50 zł) | karta niedostępna dla tej wpłaty; komunikat o przelewie |
| zdarzenie o płatności spoza systemu (to samo konto Stripe, inne zastosowanie) | brak naszych metadanych → 200, pominięte, bez alertu |
| wpłata zaksięgowana, prowizja nie spłynęła | „czeka na dane Stripe”; przebieg godzinowy; alert po 48 h |
| wpłata testowa Stripe po testach | „Usuń wpłatę testową” (wpłata, próba, zwroty, prowizje) |
| limit prób przekroczony | HTTP 429 z komunikatem (jak dziś) |
| Stripe zwraca 429 / chwilową awarię przy tworzeniu sesji | próba `FAILED`, HTTP 502 „spróbuj za chwilę”; ten sam klucz idempotencji NIE jest używany ponownie (nowa próba = nowy klucz) |
| rotacja sekretu webhooka | Stripe podpisuje obydwoma sekretami do 7 dni; wystarczy podmienić zmienną na Renderze w tym oknie |

## 8. Kto co robi: właściciel, asystent w przeglądarce, agent

### Zasada
Sekrety (klucz API, sekret podpisu webhooka) widzi i przenosi WYŁĄCZNIE właściciel: ze strony Stripe do pola w panelu Render. Asystent nie otwiera ekranów, na których sekret jest odsłonięty, nie klika „Reveal” / „Click to reveal”, nie tworzy kluczy (nowy klucz jest pokazywany od razu po utworzeniu) i nie robi zrzutów ekranu strony kluczy ani strony punktu końcowego po odsłonięciu sekretu. Jeśli sekret mimo wszystko pojawi się na ekranie w trakcie pracy asystenta — asystent przerywa, mówi o tym właścicielowi, a właściciel rotuje ten sekret (klucz: API keys ▸ ⋯ ▸ „Rotate key”; webhook: ⋯ ▸ „Roll secret”) **[DOK `/keys`, `/webhooks`]**.

### Co asystent MOŻE zrobić w panelu Stripe (po zalogowaniu się właściciela w przeglądarce asystenta)
Ścieżki **[DOK]**, chyba że zaznaczono inaczej.
| # | Czynność | Ścieżka w panelu | Uwagi |
|---|---|---|---|
| A1 | Sprawdzić dane publiczne i opis na wyciągu | Settings ▸ Business ▸ Business details ▸ „Public details” (`dashboard.stripe.com/settings/business-details`) | opis na wyciągu: 5–22 znaki łacińskie, co najmniej jedna litera; skrócony opis (prefiks) 2–10 znaków; propozycja do akceptacji właściciela, np. opis `ICPE MISSION`, prefiks `ICPE` → na wyciągu `ICPE* EVENT REG`; dane kontaktowe wsparcia i adres polityki prywatności są wymagane na paragonach |
| A2 | Ustawić wygląd strony płatności | Settings ▸ Business ▸ Branding (`dashboard.stripe.com/settings/branding`) | logo i ikona: kwadrat, min. 128 × 128 px, PNG / JPG, do 512 KB (wymagania podane dla paragonów; zakładka dla Checkout — **[ZAŁ]**); kolory marki |
| A3 | Sprawdzić metody płatności | Settings ▸ Payments ▸ Payment methods (`dashboard.stripe.com/settings/payment_methods`) | karty włączone; Apple Pay i Google Pay włączone **[ZAŁ co do nazw przełączników]**; BLIK / P24 w Stripe mogą zostać wyłączone — sesje i tak tworzymy z `payment_method_types = card` |
| A4 | Wyłączyć Adaptive Pricing | `dashboard.stripe.com/settings/adaptive-pricing` | osobno w sandboxie i w trybie produkcyjnym |
| A5 | Ustawić e-maile do klientów | Settings ▸ Business ▸ Customer emails (`dashboard.stripe.com/settings/emails`) ▸ „Payments”: „Successful payments”, „Refunds” | rekomendacja niżej; wymaga zgody właściciela (pytanie 3) |
| A6 | Sprawdzić waluty rozliczenia i rachunki | ustawienia wypłat (`dashboard.stripe.com/settings/money-management` **[DOK — adres z `/currencies`]**) | TYLKO odczyt: jakie waluty rozliczenia są włączone, w jakiej walucie jest rachunek; niczego nie zmieniać (decyzja 6: wypłat nie ruszamy) |
| A7 | Utworzyć punkt końcowy webhooka | Workbench ▸ zakładka „Webhooks” (`dashboard.stripe.com/webhooks`) ▸ „Create an event destination” ▸ „Your account” ▸ format „Snapshot” + wersja API `2026-11-18.endive` ▸ zaznaczyć zdarzenia (lista niżej) ▸ „Continue” ▸ typ „Webhook endpoint” ▸ „Continue” ▸ „Endpoint URL” = adres z Ustawień panelu ICPE (`…/payments/webhook/stripe`) + opis | asystent KOŃCZY po zapisaniu; na stronie punktu końcowego sekret `whsec_…` jest zakryty do kliknięcia „Reveal secret” — tego asystent nie klika |
| A8 | Po testach: obejrzeć dostarczenia | Workbench ▸ Webhooks ▸ punkt końcowy ▸ „Event deliveries” | statusy `Delivered` / `Pending` / `Failed`, kody HTTP; treść zdarzeń testowych nie zawiera sekretów |
| A9 | Przejrzeć logi żądań klucza (dobór uprawnień) | Developers ▸ API keys (`dashboard.stripe.com/apikeys`) ▸ ⋯ ▸ „View request logs” | UWAGA: w sandboxie lista kluczy pozwala odsłonić klucz — asystent wchodzi w logi bez klikania w wartość klucza; jeśli nie da się tego zrobić pewnie, logi przegląda właściciel |

Zdarzenia do zaznaczenia (snapshot): `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.updated`, `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`, `charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`, `charge.dispute.funds_withdrawn`, `charge.dispute.funds_reinstated`. Celowo BEZ `payment_intent.succeeded` (sekcja 2) — dokumentacja zaleca subskrybować tylko potrzebne typy.

**E-maile Stripe — ocena i rekomendacja [ZAŁ]:** wyłączyć „Successful payments” i „Refunds”. Uzasadnienie: (1) system wysyła własne maile „Otrzymaliśmy wpłatę” i „Zwróciliśmy wpłatę” w języku zgłoszenia, z saldem zgłoszenia i linkiem do strony gościa — paragon Stripe byłby drugim mailem o tym samym, w innym układzie; (2) paragon Stripe pokazuje tylko jedną transakcję, bez informacji o ratach i pozostałej kwocie; (3) paragon można w razie potrzeby wysłać ręcznie z panelu Stripe (Transactions ▸ Payments ▸ płatność ▸ „Receipt history” ▸ ⋯ ▸ „Send receipt”) **[DOK]**; (4) w sandboxie automatyczne paragony i tak nie są wysyłane **[DOK]**. Warunek: nie ustawiamy `receipt_email` w sesji (wymusiłby paragon mimo wyłączenia **[DOK]**). Zastrzeżenie: ustawienie dotyczy CAŁEGO konta Stripe — jeśli konto obsługuje coś jeszcze, decyzja należy do właściciela (pytanie 2 i 3).

### Co MUSI zrobić właściciel
| # | Czynność | Gdzie |
|---|---|---|
| W1 | Założyć / aktywować konto Stripe na właściwy podmiot (dane firmy, rachunek bankowy, weryfikacja) | `dashboard.stripe.com` |
| W2 | Zalogować się do Stripe w przeglądarce asystenta (hasło i kod 2FA wpisuje sam) | — |
| W3 | Utworzyć klucz ograniczony: Developers ▸ API keys ▸ „Create secret key” ▸ „Choose how you’ll use this key”: własna integracja ▸ „Assign permissions to your key”: uprawnienia własne wg sekcji 4 ▸ nazwa (np. `icpe-api-test`, `icpe-api-live`) ▸ „Create key” ▸ potwierdzenie 2FA ▸ skopiować wartość | Stripe; w trybie produkcyjnym klucz widać tylko raz **[DOK]** |
| W4 | Wkleić klucz do Render ▸ `icpe-api` ▸ Environment ▸ `STRIPE_SECRET_KEY` | Render |
| W5 | Na stronie punktu końcowego (utworzonego w A7) kliknąć „Reveal secret” / „Click to reveal”, skopiować `whsec_…` i wkleić do `STRIPE_WEBHOOK_SECRET` | Stripe → Render |
| W6 | Ustawić `STRIPE_ENV` (`test` / `live`) i `PAYMENTS_MODE` (`tpay,stripe`), zapisać, „Manual Deploy” `icpe-api` | Render |
| W7 | Zatwierdzić propozycje asystenta: opis na wyciągu, branding, e-maile | rozmowa |
| W8 | Decyzje o sporach i zwrotach w panelu Stripe (odpowiedź na spór, przyjęcie sporu) | Stripe |
Kluczy nie wklejać do rozmowy, plików ani repozytorium; nie robić zrzutów ekranu z kluczem.

### Kolejność — sandbox (tryb testowy)
1. W1 (konto może być jeszcze nieaktywne — sandbox działa bez weryfikacji **[ZAŁ]**), W2.
2. Przełączyć panel na sandbox (przełącznik trybu w panelu; nowy sandbox można utworzyć osobno, żeby dane testowe były odizolowane **[DOK `/keys`]**).
3. Asystent: A3, A4, A1 i A2 (w sandboxie ustawienia są osobne — powtórzyć na produkcji).
4. Agent wdraża kod; właściciel robi push i Manual Deploy `icpe-api` (jeszcze bez Stripe w `PAYMENTS_MODE`). W Ustawieniach panelu ICPE pojawia się adres webhooka.
5. Asystent: A7 (sandbox).
6. Właściciel: W3 (klucz `rk_test_…`), W4, W5, W6 (`STRIPE_ENV=test`, `PAYMENTS_MODE=tpay,stripe`), Manual Deploy.
7. Panel ICPE ▸ Ustawienia ▸ „Płatności online”: Stripe „gotowe”, środowisko testowe, czerwone ostrzeżenie.
8. Testy (niżej) na UKRYTYM evencie testowym z cennikiem PLN / EUR / USD. Asystent: A8, A9 → korekta uprawnień klucza.

### Kolejność — produkcja
1. Konto aktywne (W1), wybrane waluty rozliczenia (pytanie 1).
2. Panel w trybie produkcyjnym. Asystent: A1, A2, A3, A4, A5 (po zgodzie), A6 (odczyt), A7 (NOWY punkt końcowy produkcyjny, ten sam adres, ta sama lista zdarzeń).
3. Właściciel: W3 (klucz `rk_live_…` z uprawnieniami sprawdzonymi w sandboxie), W4, W5 (sekret produkcyjnego punktu końcowego), `STRIPE_ENV=live`, Manual Deploy.
4. Ustawienia: Stripe „gotowe”, środowisko produkcyjne, klucz „ograniczony”, brak ostrzeżeń.
5. Pierwszy test produkcyjny (niżej). Dopiero potem „Płatność online” na prawdziwych eventach.
6. Sprzątanie: usunąć wpłaty testowe („Usuń wpłatę testową”), zarchiwizować event testowy; punkt końcowy sandboxa może zostać (nie przeszkadza: ma inny sekret, jego zdarzenia odpadają na podpisie) albo zostać wyłączony.

### Scenariusze testowe — sandbox
Karty testowe **[DOK `/testing`]**: dowolna przyszła data ważności, dowolne 3 cyfry CVC.
| # | Scenariusz | Karta | Oczekiwany wynik |
|---|---|---|---|
| T1 | Polak, PLN, zadatek kartą z lejka | `4242 4242 4242 4242` | powrót `?pay=return`, wpłata zaksięgowana, status „Zadatek wpłacony”, mail „Otrzymaliśmy wpłatę”, w „Płatnościach” „online (Stripe)” ze znacznikiem TEST |
| T2 | Polak widzi dwa kafle; wybiera Tpay | — | działa jak dotąd (regresja Tpay) |
| T3 | Gość z Włoch, EUR, strona Stripe po włosku | `4000 0000 0000 3220` (3-D Secure wymagane) | po uwierzytelnieniu wpłata w EUR; kafel EUR |
| T4 | Gość z USA, USD | `5555 5555 5555 4444` | wpłata w USD; kafel USD |
| T5 | Karta wydana w Polsce | `4000 0061 6000 0005` | jak T1 |
| T6 | 3-D Secure porzucone / nieudane | `4000 0027 6000 3184` (zawsze uwierzytelnianie) — odrzucić w oknie testowym | brak wpłaty; próba `PENDING`, potem `EXPIRED`; gość może zapłacić ponownie |
| T7 | Odmowa banku | `4000 0000 0000 0002` (odmowa), `4000 0000 0000 9995` (brak środków) | błąd na stronie Stripe; u nas nic; druga próba kartą `4242…` na tej samej sesji przechodzi |
| T8 | „Wstecz” na stronie Stripe | — | `?pay=cancel`, baner, ponowne „Zapłać” daje ten sam link |
| T9 | Druga rata z maila z przypomnieniem; „Inna kwota” poniżej wymaganej i powyżej pozostałej | `4242…` | odmowa kwot spoza zakresu; poprawna kwota zaksięgowana |
| T10 | Ponowione zdarzenie (Workbench ▸ zdarzenie ▸ „Resend”) | — | nadal jedna wpłata; odpowiedź 200 |
| T11 | Webhook wyłączony na czas płatności (chwilowo zły `STRIPE_WEBHOOK_SECRET` albo uśpione API) | `4242…` | `pay/refresh` księguje przy powrocie gościa; późniejsze ponowienie zdarzenia nic nie zmienia |
| T12 | Prowizja | `4242…`; dla natychmiastowo dostępnego salda `4000 0000 0000 0077` | po `charge.updated` wiersz prowizji i netto; „Odśwież prowizję” działa; EUR / USD pokazują kurs, gdy rozliczenie w PLN |
| T13 | Zwrot częściowy, potem reszta, z panelu ICPE | wpłata z T1 | dwa wiersze zwrotu, po drugim „ZWRÓCONO”, maile do gościa, ruchy w CSV |
| T14 | Zwrot z panelu Stripe (Payments ▸ ⋯ ▸ „Refund payment”) | wpłata z T4 | w panelu ICPE zwrot „zlecony w panelu Stripe”, mail do organizatora |
| T15 | Zwrot asynchroniczny udany / nieudany | `4000 0000 0000 7726` / `4000 0000 0000 5126` | udany: `DONE`; nieudany: zwrot → `FAILED`, wpłata wraca do `PAID`, alert |
| T16 | Zwrot „do wyjaśnienia” (symulacja: limit czasu ustawiony na 1 ms w teście jednostkowym; w sandboxie — „Sprawdź w Stripe”) | — | `UNCERTAIN` → rozstrzygnięty automatycznie przez `refund.created` |
| T17 | Spór | `4000 0000 0000 0259` | znacznik „SPÓR”, mail, „Zwróć” wyłączone; po zamknięciu sporu znacznik wyniku |
| T18 | Dwie sesje opłacone (dwie karty przeglądarki) | `4242…` ×2 | dwie wpłaty, alert o nadpłacie |
| T19 | Zmiana kraju zgłoszenia (PL → DE) przy otwartej sesji | — | sesja wygaszona; nowa płatność w EUR |
| T20 | Zgłoszenie anulowane przy otwartej sesji | — | sesja wygaszona |
| T21 | Pomylone klucze: `STRIPE_ENV=live` z kluczem `rk_test_…` | — | Ustawienia: „klucz nie pasuje do środowiska”, karta niewidoczna dla gości |
| T22 | Zdarzenie z sandboxa wysłane na serwer z sekretem produkcyjnym (po przejściu na produkcję) | — | 400, nic zaksięgowane |
| T23 | Eksport dla księgowości | — | plik otwiera się w Excelu; wpłaty, zwroty, prowizje, kursy; wiersze testowe tylko po zaznaczeniu |
| T24 | Wygaśnięcie sesji (krótkie `expires_at` nie jest możliwe: minimum 30 min) | — | po 30–60 min próba `EXPIRED` (zdarzenie `checkout.session.expired`) |
| T25 | Regresja: event tylko PLN, tryb `PAYMENTS_MODE=tpay` (bez Stripe) | — | zachowanie identyczne jak przed wdrożeniem |

### Pierwszy test produkcyjny
1. Ukryty event testowy, kwota 5 zł (powyżej minimum 2,00 PLN). Prawdziwa karta właściciela.
2. Zapłata → wpłata bez znacznika TEST, mail, prowizja i netto po kilku–kilkudziesięciu minutach.
3. Zwrot częściowy 2 zł z panelu ICPE, potem zwrot reszty; sprawdzić maile, panel Stripe i wyciąg karty (opis na wyciągu!).
4. To samo dla EUR i USD (zgłoszenie z krajem DE i US, kwoty rzędu 2 EUR / 2 USD) — sprawdzić walutę rozliczenia, kurs i prowizję w kaflach oraz w CSV.
5. Koszt testu: prowizje Stripe od trzech małych płatności (nie są oddawane przy zwrocie **[DOK]**).
6. Zamknąć event testowy; dopiero wtedy włączyć „Płatność online” na prawdziwym evencie z cennikiem wielowalutowym.

## 9. Etapy

| Etap | Zakres | Szacunek | Zależności |
|---|---|---|---|
| S0 | Przygotowanie konta: W1, W2, A1–A6 w sandboxie; odpowiedzi na pytania z sekcji 10 | 1–2 h asystenta + czas właściciela | brak — można zacząć od razu |
| S1 | Konfiguracja i tryby: `payments-config.ts`, `stripe-config.ts`, `PAYMENTS_MODE` jako lista, `render.yaml`, `GET /admin/payments/online-status` z blokiem Stripe, kafel w Ustawieniach | 3–4 h | brak (nie dotyka walut) |
| S2 | `stripe-verify.ts` + testy; `stripe.service.ts` (na podstawionym `fetch`); tabela `StripeEvent`; `POST /payments/webhook/stripe` z samą weryfikacją i deduplikacją | 5–7 h | brak |
| S3 | Reguła `onlineProvidersFor`, `GET /payments/config` per waluta, `pay` z wyborem dostawcy, sesja Checkout, `bookStripeSession`, `pay/refresh`, wygaszanie sesji, `SUM_PROVIDERS`, alerty | 10–14 h | **WYMAGA zakończonej wielowalutowości**: `Registration.currency` ustawiane z kraju; `paidMap` liczy tylko wpłaty w walucie zgłoszenia; `summarize` / `onlinePayBounds` w walucie zgłoszenia; blokada zmiany waluty przy istniejących wpłatach; `formatMoney` w komunikatach API |
| S4 | Front gościa: kafle w lejku, przełącznik na `/z/:token`, powroty, tłumaczenia ×5; maile (przycisk dla gości spoza Polski, nazwa operatora) | 8–10 h | S3; teksty walut z wielowalutowości |
| S5 | Zwroty: `RefundsService` na dostawcę, zdarzenia `refund.*`, zwrot z panelu Stripe, `refund.failed`, „Sprawdź w Stripe”; panel („Zwróć” dla Stripe) | 7–9 h | S3 |
| S6 | Prowizje: `PaymentFee`, doczytywanie (`charge.updated`, przebieg godzinowy), wiersz prowizji / netto, kafle per waluta, `payments-ledger`, CSV dla księgowości | 9–12 h | S3; S5 dla ruchów zwrotów |
| S7 | Spory: znacznik, maile, wiersze `PaymentFee`, „Pomoc” | 3–4 h | S3, S6 |
| S8 | Panel — reszta: `OnlinePaymentWarning`, dashboard per waluta, „Usuń wpłatę testową” dla Stripe, `CONTRACT.md`, „Pomoc”, `session_notes.md` | 4–5 h | S3–S7 |
| S9 | Testy w sandboxie (T1–T25), poprawki, dobór uprawnień klucza | 6–8 h + czas właściciela | wszystko wyżej; hasła i klucze wpisuje właściciel |
| S10 | Produkcja: punkt końcowy, klucz, test na małych kwotach w trzech walutach, sprzątanie | 2–3 h + czas właściciela | S9; aktywne konto Stripe |
Razem ok. 58–78 h pracy agenta. S1 i S2 można zrobić równolegle z wielowalutowością, pod warunkiem że NIE dotykają plików, które zmienia tamten agent (`shared/src/pricing.ts`, `registrations.service.ts`, `payment-plan.service.ts`) — bezpieczniej zacząć po jego commicie.

Zasady wykonania (z `session_notes.md` **[KOD]**): każda zmiana w `shared/src` ma lustro w `api/src/_shared/`; po każdej zmianie w `api/` — sprawdzenie z PRAWDZIWYMI typami Prisma (procedura z wpisu 26.11.2026; zwykłe `tsc --noEmit` w `api` ich nie sprawdza); zmiany schematu tylko addytywne (`prisma db push` przy starcie na Renderze); nagłówków CORS nie ruszać (webhook Stripe to żądanie serwer–serwer, CORS go nie dotyczy); front wdraża się przed API — nowy front musi działać ze starym API (pola `providers`, `byCurrency` traktować jako opcjonalne); stary front z nowym API działa, bo `provider` w `pay` jest opcjonalny; po pracy wpis w `session_notes.md` i komenda push z listą plików (bez `git add -A`); push robi właściciel; `icpe-api` wymaga Manual Deploy.

Wymagania wobec wielowalutowości (do przekazania tamtemu agentowi albo sprawdzenia po jego pracy):
1. `Registration.currency` jest jedynym źródłem waluty zgłoszenia i jest ustawiane na serwerze z kraju zamieszkania.
2. `paidMap` (a przez nie `syncStatus`, `finance`, przypomnienia, strona gościa) wlicza tylko wpłaty w walucie zgłoszenia; `finance` i dashboard nie sumują różnych walut w jedną liczbę.
3. Zmiana waluty zgłoszenia z zaksięgowanymi wpłatami jest zablokowana albo wymaga jawnego potwierdzenia admina; przed zmianą wywoływany jest punkt zaczepienia „wygaś próby online”.
4. Kwoty w komunikatach API, mailach i panelu przechodzą przez `formatMoney(kwota, waluta, język)`.
5. `PaymentRefund.currency` i `OnlinePayment.currency` przestają być zawsze `PLN`.

## 10. Otwarte pytania do właściciela

1. **Waluta rozliczenia na koncie Stripe:** czy konto ma (albo dostanie) rachunki bankowe w EUR i USD i rozliczanie w tych walutach, czy wszystko ma być przeliczane przez Stripe na PLN? Od tego zależy, w jakiej walucie są prowizje i netto w kaflach i w CSV, ile kosztuje przewalutowanie i czy minimalna wpłata w EUR / USD podlega minimum 2 PLN. Plan działa w obu wariantach; księgowość powinna wybrać.
2. **Czy to konto Stripe obsługuje (albo będzie obsługiwać) cokolwiek poza rejestracją ICPE** (np. icpebook.org, darowizny)? Jeśli tak: zmiany ustawień konta (e-maile, branding, opis na wyciągu, Adaptive Pricing) dotkną także tamtych płatności i trzeba je uzgodnić; rozważyć osobne konto Stripe dla rejestracji.
3. **Zgoda na wyłączenie e-maili Stripe do klientów** („Successful payments”, „Refunds”) na rzecz naszych maili — tak / nie.
4. **Plan Render dla `icpe-api`:** przy planie `free` API usypia; Checkout czeka na naszą odpowiedź do 10 s, potem odsyła gościa, a zdarzenie wraca dopiero w ponowieniu. `pay/refresh` to łagodzi, ale przed startem zapisów z kartą warto przejść na plan, który nie usypia (pytanie otwarte od planu 20).
5. **Na jaki podmiot jest konto Stripe i co ma być na wyciągu karty** (nazwa do 22 znaków łacińskich; goście z zagranicy muszą ją rozpoznać, bo nierozpoznana nazwa to najczęstsza przyczyna sporów).

## 11. Niepotwierdzone w dokumentacji (do sprawdzenia w sandboxie albo na dodatkowych stronach)

1. Dokładne pola `line_items[][price_data]` (`currency`, `unit_amount`, `product_data[name]`) i pole `adaptive_pricing[enabled]` — pobrana strona referencyjna pokazuje te parametry zwinięte; kształt przyjęty wg powszechnie znanego API. Pierwsze żądanie w sandboxie to potwierdzi (błąd 400 nazwie złe pole).
2. Limity metadanych (liczba kluczy, długość klucza i wartości) — strony `/api/metadata` nie pobrano; używamy dwóch krótkich kluczy.
3. Czy metadane z `payment_intent_data[metadata]` są widoczne na obiekcie obciążenia (`charge.metadata`) w zdarzeniach `charge.*`. Plan dopasowuje po `payment_intent`, więc nie jest to konieczne, ale wpływa na obsługę zdarzeń w złej kolejności.
4. Nazwy i pełna lista zdarzeń `checkout.session.expired` oraz `charge.dispute.*` (poza `charge.dispute.funds_reinstated`, które jest w `/refunds`) — nazwy wzięte ze zlecenia; katalogu zdarzeń (`/api/events/types`) nie pobrano. Asystent zobaczy je na liście przy tworzeniu punktu końcowego (A7).
5. Punkty API `POST /v1/checkout/sessions/{id}/expire`, `GET /v1/refunds?payment_intent=…`, `GET /v1/payment_intents/{id}`, `GET /v1/balance_transactions/{id}` — standardowe, ale ich stron nie pobrano.
6. Dokładne nazwy pozycji uprawnień klucza ograniczonego w panelu (sekcja 4) — strony `/keys/permissions-reference` nie pobrano; dobór metodą „logi żądań w sandboxie”.
7. Czy autoryzacja nagłówkiem `Authorization: Bearer` jest równoważna HTTP Basic dla API v1 (przykłady v1 używają `-u klucz:`; przykłady v2 — `Bearer`). Implementacja: Basic, zgodnie z przykładami v1.
8. Sekret podpisu jako klucz HMAC: w całości, z prefiksem `whsec_`, bez dekodowania — dokumentacja mówi tylko „użyj sekretu punktu końcowego jako klucza”. Test T1 w sandboxie rozstrzyga od razu (zły wariant = każdy podpis błędny).
9. Waluty rozliczenia dostępne dla konta w Polsce i opłata za rozliczanie w dodatkowej walucie — strona `/payments/currencies/settlement-payouts` odsyła do `/payouts/multi-currency-settlement` i cennika; nie pobrano. Asystent odczyta to z panelu (A6).
10. Apple Pay / Google Pay na hostowanej stronie Checkout: czy pojawiają się automatycznie przy `payment_method_types = card` i włączonych portfelach w ustawieniach oraz czy hostowana strona nie wymaga rejestracji naszej domeny — nie pobrano strony o portfelach. Do sprawdzenia w sandboxie na telefonie (T1) i w ustawieniach metod płatności (A3). Jeśli się nie pojawią: usunąć `payment_method_types` i sterować metodami w panelu albo parametrem `excluded_payment_method_types` (jest na liście parametrów sesji **[DOK]**).
11. Zakładka brandingu dla Checkout i dokładne nazwy przełączników metod płatności w panelu — ścieżki do stron ustawień są z dokumentacji, nazwy elementów na nich nie.
12. Czas pierwszego ponowienia webhooka i limit czasu odpowiedzi — dokumentacja podaje tylko „do 3 dni, rosnące odstępy” (produkcja) i „3 razy w ciągu kilku godzin” (sandbox) oraz 10 s oczekiwania Checkout przed przekierowaniem.
13. Czy transakcja salda zwrotu ma własną prowizję (dokumentacja: prowizja pierwotna nie jest oddawana; zwrot „może wiązać się z opłatą”) i jakie pola niosą zdarzenia `charge.dispute.funds_*` — T13–T17.
14. Stawki prowizji Stripe (karty polskie, EOG, spoza EOG, przewalutowanie, opłata za spór) — to cennik (`stripe.com/pricing`) i umowa, nie dokumentacja API; system pokazuje prowizję FAKTYCZNĄ z transakcji salda, więc stawek nie trzeba wpisywać w kod.
15. Czy sandbox działa przed aktywacją konta (weryfikacją firmy) — przyjęte, że tak.
16. Wymagania Stripe wobec strony sprzedawcy (regulamin, polityka zwrotów, dane kontaktowe) i dopuszczalność przyjmowania opłat za rekolekcje / darowizn przez dany typ konta — wynikają z umowy i weryfikacji konta, nie z dokumentacji API.
17. Tpay: czy `GET /transactions/{id}` zwraca prowizję — niepotwierdzone już w planie 20; do sprawdzenia przy okazji, bez wpływu na ten plan.
