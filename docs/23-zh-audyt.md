# 23 — Audyt języka chińskiego (zh-CN, uproszczony) w systemie rejestracji

Stan repozytorium: 18.12.2026 (HEAD `cc9795a` + niezatwierdzone zmiany innego agenta w `shared/src/declarations.ts`, `api/prisma/schema.prisma`, `notifications.service.ts`). Zakres: wydarzenie „United In Mission” (slug `united-in-mission`) — strona wydarzenia i formularz rejestracji. Ten plik niczego w kodzie nie zmienia; poprawki są w plikach danych:

- `docs/23-zh-locale-poprawki.json` — poprawki do `app/src/locales/zh.json` (82 klucze),
- `docs/23-zh-maile-poprawki.json` — poprawki tekstów zh w mailach i komunikatach + gotowe tłumaczenia szablonów bez zh,
- `docs/23-zh-landing-poprawki.json` — poprawki tekstów zh strony wydarzenia (22 pola),
- `docs/23-zh-tresc-eventu-uim.md` — chińskie teksty do wpisania w panelu.

## 1. Wniosek w trzech zdaniach

Chiński jest w kodzie obsłużony prawie wszędzie: przełącznik, wykrywanie języka, `<html lang>`, daty, kwoty, nazwy krajów, waluta, strona Stripe, osiem typów maili, komunikaty o pokojach i dodatkach. Istniejące tłumaczenie interfejsu jest kompletne (691 / 691 kluczy w HEAD, 700 / 700 z nowymi kluczami `decl.*` z 18.12; zmienne zgodne, zero znaków tradycyjnych) i dobrej jakości; poprawki to głównie terminologia, kilka błędów znaczenia i typografia. Do zrobienia przed włączeniem zostają cztery rzeczy: podpowiedź o alfabecie łacińskim w polach imienia i nazwiska (załatwia ją sam plik locale), chińska treść eventu w panelu, decyzja co do polskich maili „Zaproś gościa” oraz sprawdzenie, czy strona w ogóle ładuje się z Chin kontynentalnych.

## 2. Gdzie lista języków jest wpisana na sztywno

`zh` jest na każdej z tych list — nic nie trzeba dopisywać.

| Plik | Co | Stan zh |
|---|---|---|
| `app/src/i18n.ts:20` | `supportedLngs`, zasoby, zapas `zh → en → pl` | jest |
| `app/src/lib/langPref.ts:15–17` | typ `Lang`, `KNOWN` | jest |
| `app/src/components/ui/LanguageSwitch.tsx:5–6` | etykieta „中文”, kolejność | jest |
| `app/src/lib/utils.ts:15`, `shared/src/pricing.ts:603` | `zh → zh-CN` dla `Intl` | jest |
| `app/src/lib/countries.ts:29, 56` | nazwy krajów i sortowanie `zh-Hans` | jest |
| `app/src/pages/PublicFunnel.tsx:1079, 1231` | `locale` zgłoszenia i leada | jest |
| `shared/src/types.ts:3, 26` | `Locale`, `Localized` (ko / zh opcjonalne) | jest |
| `shared/src/landing.ts:18`, `shared/src/linkPreview.ts:27–30` | języki landingu i podglądu linku (`zh_CN`) | jest |
| `shared/src/currencies.ts:120` | język → waluta (zh → USD) | jest |
| `shared/src/declarations.ts` (nowe) | deklaracje udziału w 5 językach | jest |
| `api/src/registrations/dto/create-registration.dto.ts:57` | `@IsIn([... 'zh'])` | jest |
| `api/src/registrations/{leads,waitlist}.service.ts` | locale leada / listy oczekujących i język maila | jest |
| `api/src/notifications/notifications.service.ts:23` | `MailLang = pl / en / ko / zh` | jest |
| `api/src/payments/stripe.service.ts:201` | `CHECKOUT_LOCALES` | jest |
| `app/src/components/admin/events/EventEditForm.tsx:51` | `OPTIONAL_LANGS = it, ko, zh` (pole „Języki strony”) | jest |
| `app/src/pages/LiveScreen.tsx:240` | ekran na żywo: tylko `en` / `pl` | brak (celowo) |
| `api/src/invitations/*.ts` | maile zaproszeń: `locale: 'pl'` wpisane na sztywno | brak (patrz 6) |

## 3. Zachowanie interfejsu po chińsku

**Przełącznik.** „中文” pojawia się tylko wtedy, gdy event ma `zh` w `locales` (PL i EN są zawsze). Działa na `/r/<slug>`, `/z/<token>`, `/g/<token>`, `/i/<token>`. Strona główna `/` (lista wydarzeń) nie ma przełącznika — pokazuje PL albo EN.

**Wykrywanie języka przeglądarki.** `norm()` w `langPref.ts` bierze dwie pierwsze litery, więc `zh`, `zh-CN`, `zh-SG`, `zh-TW`, `zh-HK`, `zh-Hant` → wszystkie dają `zh`, czyli chiński UPROSZCZONY. Gość z Tajwanu albo Hongkongu (pismo tradycyjne) zobaczy znaki uproszczone — czytelne, ale nie „swoje”; może przełączyć na EN. Kolejność: `?lang=zh` w adresie → zapamiętany wybór → język przeglądarki → EN. Przy pierwszym wejściu jest krótkie mignięcie EN, zanim dociągną się języki eventu (start `resolveLang(['pl', 'en'])` w `i18n.ts`) — kosmetyka, tak samo działa IT i KO.

**`<html lang>`.** `i18n.ts:37` ustawia `zh-Hans`. To poprawne: przeglądarka dobiera glify chińskie (nie japońskie) i reguły łamania wierszy.

**Daty i liczby (`Intl`, `zh-CN`)** — sprawdzone w Node 22:

| Co | Wynik |
|---|---|
| data pełna | `2027年8月22日` |
| dzień i miesiąc | `8月22日` |
| z dniem tygodnia | `2027年8月22日星期日` |
| data z godziną (czas polski) | `2027年8月22日 16:00` |
| PLN | `PLN 1,890` (z groszami `PLN 32.50`) |
| EUR | `€1,890` |
| USD | `US$1,890` |

Jedno miejsce wychodzi niezgrabnie: `formatDateRange` (`app/src/lib/utils.ts:26`) składa zakres jako „dzień miesiąc – pełna data”, co po chińsku daje `8月22日 – 2027年8月27日` (rok dopiero w drugiej części). Używane w nagłówkach `/z/<token>`, `/g/`, `/i/`, na liście wydarzeń i jako zapas w nagłówku landingu (landing UIM ma własny `dateText`, więc tam problemu nie ma). Podobnie `linkPreviewDateRange` i `whenOf` w `leads.service.ts` dają `2027年8月22日 – 2027年8月27日` (poprawne, tylko długie). Zalecany zapis dla zh: `2027年8月22日–27日`.

**Waluta (reguła kraj → waluta, `shared/src/currencies.ts:112`).** Potwierdzone: Polska → PLN, kraje z listy europejskiej → EUR, każdy inny kod ISO → USD. Chiny (CN), Hongkong (HK), Tajwan (TW), Makau (MO), Singapur (SG), Malezja (MY) nie są na liście europejskiej → **USD**. Gdy kraj nie jest jeszcze wybrany, decyduje język: `zh` → USD. Warunek: event musi mieć kompletny cennik USD — produkcyjny UIM ma cenniki EUR i USD (odczyt publicznego API). Bez cennika USD gość zobaczyłby PLN.

**Nazwy krajów.** `Intl.DisplayNames('zh-Hans')`: 波兰, 中国, 新加坡, 美国, 韩国, 马耳他… Uwaga: Hongkong i Makau wyświetlają się jako „中国香港特别行政区”, „中国澳门特别行政区”, Tajwan jako „台湾” — to dane przeglądarki (CLDR), nie nasz tekst. Lista „częstych krajów” (`COMMON_COUNTRY_CODES`) zawiera CN; nie ma HK, TW, SG, MY — są niżej, w liście alfabetycznej (wg pinyin).

**Imię i nazwisko.** Formularz ma dwa pola: najpierw imię („名”), potem nazwisko („姓”) — odwrotnie niż chiński zwyczaj, ale zgodnie z resztą systemu; etykiety są jednoznaczne. Krok „Uczestnicy” ma jedno pole „姓名”, wypełniane automatycznie jako `imię + spacja + nazwisko`. **Formularz nigdzie nie mówi, jakim alfabetem pisać**, a obecne przykłady w polach są chińskimi znakami („小明”, „王”, „王小明”) — gość wpisze 王小明, a ośrodek, recepcja i lista pokoi potrzebują zapisu łacińskiego. Rozwiązanie bez zmiany kodu (jest w `23-zh-locale-poprawki.json`): etykiety „名（拼音或英文）”, „姓（拼音或英文）”, „姓名（拼音或英文）” i łacińskie przykłady („Xiaoming”, „Wang”, „Xiaoming Wang”). Rozwiązanie pełne (zmiana kodu, zalecane): osobny tekst podpowiedzi pod polami, nowy klucz `applicant.name_hint`:

> 请按护照上的拼音（拉丁字母）填写姓名，以便中心和报到处登记。

oraz miękkie ostrzeżenie, gdy pole zawiera znaki spoza alfabetu łacińskiego (nie blokada — w innych wydarzeniach zapis w znakach może być pożądany).

**Maile a imię.** Powitanie to `${imię}，您好！` (tylko w przypomnieniu o niedokończonym zgłoszeniu; pozostałe maile zaczynają się od „您好！”). Samo imię bez nazwiska + 您好 jest poprawne i ciepłe; przy zapisie łacińskim wyjdzie „Xiaoming，您好！”. Nigdzie w mailach do gościa nie ma zlepku „imię nazwisko”, więc kolejność nie jest problemem.

**Telefon.** Przykład w polu telefonu jest wpisany w kodzie: `+48 600 000 000` (`Step0Applicant.tsx:75`) — we wszystkich językach. Dla zh lepszy byłby przykład z kluczem locale (np. `+86 138 0013 8000`, jak już jest w `guest.phone_ph`).

**Czcionki.** Strona ładuje z Google Fonts dwa kroje: Newsreader (szeryfowy, nagłówki) i Plus Jakarta Sans (tekst). Żaden nie ma znaków chińskich, więc każdy znak chiński rysuje czcionka systemowa:

| System | Tekst (`sans-serif`) | Nagłówki (`serif`) |
|---|---|---|
| iOS / macOS | PingFang SC | Songti SC |
| Windows | Microsoft YaHei | SimSun (宋体) — cienki, przy dużych rozmiarach wygląda staro |
| Android | Noto Sans CJK SC | Noto Serif CJK SC albo (częściej) bezszeryfowy |

Nagłówki się nie „rozsypują”, ale wyglądają różnie na różnych urządzeniach, a mieszanka łacińskiego Newsreadera z chińskim SimSun na Windows jest nieładna. Grubość 500 / 600 nie istnieje w SimSun i Songti — przeglądarka pogrubia sztucznie. Kursywy w części publicznej nie ma (sprawdzone), więc nie ma problemu sztucznie pochylonych znaków. Propozycja (do `app/src/index.css`, sekcja `@layer base`, oraz na końcu `landing.css`):

```css
/* Chiński: jedna rodzina bezszeryfowa dla tekstu i nagłówków; łacina zostaje w krojach strony. */
html:lang(zh) body {
  font-family: 'Plus Jakarta Sans', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei',
    'Noto Sans CJK SC', 'Source Han Sans SC', sans-serif;
  line-break: strict;        /* interpunkcja nie zaczyna wiersza */
  overflow-wrap: break-word; /* długie adresy łacińskie i e-maile */
}
html:lang(zh) .font-serif,
html:lang(zh) .lp-hero__title, html:lang(zh) .lp-h2, html:lang(zh) .lp-subhead,
html:lang(zh) .lp-fact__v, html:lang(zh) .lp-person__name {
  font-family: 'Newsreader', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei',
    'Noto Sans CJK SC', 'Source Han Sans SC', sans-serif;
  font-weight: 600;
  letter-spacing: 0;
}
```

(`:lang(zh)` pasuje do `zh-Hans`. Nazwy klas nagłówków landingu trzeba porównać z `landing.css` — tytuł w nagłówku to pierwsza reguła z `font-family: 'Newsreader'` w linii 39.) Kwoty (`.lp-amount`, `.lp-step__pct`) mogą zostać w Newsreaderze — to cyfry i łacina.

**Google Fonts a Chiny kontynentalne.** `app/index.html:36` ładuje arkusz z `fonts.googleapis.com` zwykłym `<link rel="stylesheet">`, czyli blokująco. W Chinach kontynentalnych domeny Google bywają niedostępne lub bardzo wolne — przeglądarka może czekać na ten arkusz kilkanaście–kilkadziesiąt sekund, zanim cokolwiek narysuje. Nie dało się tego sprawdzić z piaskownicy. Zalecenie: ładować czcionki nieblokująco (`media="print" onload="this.media='all'"`) albo trzymać pliki czcionek we własnym `public/`. To samo dotyczy linku „在 Google 地图中打开” (Google Maps nie działa w Chinach bez VPN — gość i tak będzie go używał dopiero w Polsce) i przycisku „Google 日历” (obok jest plik `.ics`, który działa wszędzie).

**Łamanie wierszy i interpunkcja.** Chiński łamie się między dowolnymi znakami, więc nic nie wystaje z przycisków ani tabel. Dla koreańskiego jest `word-break: keep-all`; dla chińskiego nie jest potrzebne. `text-transform: uppercase` na nadtytułach nie ma wpływu na znaki chińskie; odstępy między literami są już zmniejszone dla `zh-Hans` (`landing.css:37`). Teksty używają interpunkcji pełnej szerokości; wyjątki poprawione w plikach poprawek. Trzy miejsca, gdzie interpunkcję ASCII dokleja KOD (kosmetyka): `InviteConfirm.tsx:598` („您好 Imię, 诚挚邀请您参加！” — przecinek ASCII), `EventLanding.tsx:709` (lista typów pokoi łączona przez `', '`), `notifications.service.ts` `scheduleLines` („定金: PLN 480” — dwukropek ASCII).

**Długości tekstów w przyciskach.** Żaden chiński tekst przycisku nie jest szerszy od angielskiego (liczone: znak chiński = 2 jednostki, łaciński = 1). Najdłuższe: „是的，他们不需要住宿” (20 wobec 30 w EN), „我来为他们分配房间” (18 wobec 26).

**Zasada spacji** (przyjęta we wszystkich plikach poprawek, zgodna z broszurą ZH i stroną wydarzenia): (1) spacja między tekstem chińskim a wyrazami łacińskimi, kodami i kwotami (`ICPE Mission 团体`, `支付 PLN 1,890`), godziny zegarowe też ze spacją; (2) bez spacji między liczbą a chińskim klasyfikatorem i w datach (`5晚`, `3岁`, `200个名额`, `2027年8月22日–27日`); (3) nigdy spacji przy interpunkcji pełnej szerokości. Plik `zh.json` stosował dotąd zapis „3 分钟”, a landing i broszura „5晚” — stąd 19 poprawek czysto typograficznych w locale.

## 4. Formularz krok po kroku (po zastosowaniu poprawek locale)

| Krok | Stan |
|---|---|
| Strona wydarzenia (landing) | 109 pól tekstowych ma wersję zh; cennik, harmonogram wpłat, liczniki i daty progów pochodzą z systemu i tłumaczą się same |
| 0 — dane zgłaszającego | etykiety, kraje po chińsku, lista wspólnot (nazwy własne łacińskie), przykłady — po poprawkach łacińskie |
| 1 — uczestnicy | komplet; nowe „deklaracje udziału” (akcja ewangelizacyjna) mają pole `zh` w konfiguracji |
| 2 — diety i uwagi | etykiety diet z `shared/src/diets.ts` (不含肉类（素食）, 纯素, 无麸质, 不含乳制品) |
| 3 — pokój | nazwy typów pokoi z panelu (dziś brak `zh` → gość widzi EN); dopisek z pola „tag” typu pokoju jest zwykłym tekstem po polsku („Bardzo ograniczona liczba”) — patrz 9 |
| 4 — opcje i zgody | komplet; dodatki z szablonów (加床, 婴儿旅行床) mają zh; linki `/rodo` i `/regulamin` — patrz 9 (problem we wszystkich językach) |
| Sposób płatności, podsumowanie | komplet; dane przelewu, harmonogram z nazwami rat 定金 / 第二期 / 尾款 (tłumaczone automatycznie z „Zadatek”, „II rata”, „Dopłata”) |
| Ekran po wysłaniu | komplet |

## 5. Maile — typ × język

`L(lang, { pl, en, ko, zh })` wymusza komplet czterech języków, więc każdy szablon, który jej używa, ma zh. Języka włoskiego w mailach nie ma — gość IT dostaje EN (`mailLangOf`).

| Typ maila | Kiedy | PL | EN | KO | ZH | IT |
|---|---|---|---|---|---|---|
| `CONFIRMATION` | po wysłaniu zgłoszenia | tak | tak | tak | **tak** | → EN |
| `REGISTRATION_REMINDER` | 3 h po porzuceniu formularza | tak | tak | tak | **tak** | → EN |
| `WAITLIST_OPEN` | start zapisów (lista oczekujących) | tak | tak | tak | **tak** | → EN |
| `ACCOMMODATION_CHANGED` | gość zmienił nocleg | tak | tak | tak | **tak** | → EN |
| `PAYMENT_DUE_SOON` / `PAYMENT_OVERDUE` | przypomnienie o racie / zaległość | tak | tak | tak | **tak** | → EN |
| `PAYMENT_RECEIVED` | zaksięgowana wpłata online | tak | tak | tak | **tak** | → EN |
| `PAYMENT_REFUNDED` | zwrot wpłaty | tak | tak | tak | **tak** | → EN |
| `GUEST_INVITATION` | uczestnik zaprasza gościa („Zaproś gościa”) | tak | **nie** | nie | **nie → PL** | nie |
| `GUEST_INVITE_LINK` | admin rozsyła link „Zaproś gościa” | tak | nie | nie | **nie → PL** | nie |
| `INVITATION` | zaproszenie od organizatora | tak | nie | nie | nie → PL | nie |
| `INVITE_CONFIRMED`, `INVITE_PRECONFIRMED` | eventy „na zaproszenie” | tak | nie | nie | nie → PL | nie |
| `PAYMENT_REMINDER` | stary szablon; wywołania nie znaleziono | tak | nie | nie | nie | nie |
| `COURSE_*`, `BOOK_NEWSLETTER_CONFIRM` | formacja online, lista książki | — | — | — | nie dotyczy rejestracji | — |
| `ACCOMMODATION_CHANGED_ADMIN`, `ONLINE_PAYMENT_ALERT`, `TEST` | do organizatora | tak | — | — | — (celowo PL) | — |

**Co dostanie gość ZH w United In Mission:** potwierdzenie, przypomnienia o ratach, potwierdzenia wpłat i zwrotów, zmianę noclegu — po chińsku, z kwotami `US$…` i datami `2027年4月20日`. Jedyny wyjątek to ścieżka „Zaproś gościa”, która w tym evencie jest WŁĄCZONA (do 5 osób na zgłoszenie): osoba zaproszona przez chińskiego uczestnika dostanie mail **po polsku** („… zaprasza Cię — United In Mission”). To samo spotyka dziś gości EN, IT i KO. Gotowe teksty EN i ZH są w `23-zh-maile-poprawki.json` (`_szablony_bez_zh`).

Jakość istniejących tekstów zh w mailach: dobra; 11 poprawek (jeden błąd znaczenia — „零钱”, jedno niejasne zdanie o operatorze, cudzysłowy 「」 → “ ”, 嘉宾 → 亲友, 备注 → 附言) + 3 typograficzne w `shared/`.

## 6. Płatności

**Stripe.** `online-payments.service.ts:441` przekazuje `locale: reg.locale`, a `stripe.service.ts:296` wysyła `locale=zh` (Stripe Checkout: `zh` = chiński uproszczony). Opis pozycji na stronie Stripe: „<tytuł eventu> — 报名 <numer>”. Metody: wyłącznie `card` (`stripe.service.ts:299`) — Visa, Mastercard oraz portfele Apple Pay / Google Pay. **Uwaga rzeczowa, nie językowa:** wielu gości z Chin kontynentalnych ma tylko karty UnionPay i płaci Alipay / WeChat Pay; Google Pay w Chinach nie działa. Stripe potrafi przyjmować UnionPay, Alipay i WeChat Pay, ale to wymaga włączenia w koncie Stripe i dopisania metod w kodzie — osobna decyzja. Przelew SWIFT w USD z Chin jest możliwy, ale uciążliwy (limity dewizowe, opłaty).

**Tpay.** Reguła `onlineProvidersFor` daje Tpay tylko zgłoszeniom z Polski — gościa ZH nie dotyczy. Teksty „BLIK · 快速银行转账（Tpay）” są przetłumaczone na wypadek gościa z Polski czytającego po chińsku.

**Strona po powrocie z płatności** (`pay.return.*`, `pay.still_pending`) — komplet zh.

## 7. Komunikaty błędów z API

Wszystkie wyjątki rzucane gościowi są **po polsku** (`registrations.service.ts`, `online-payments.service.ts`), z dwoma wyjątkami, które mają komplet języków łącznie z zh: brak wolnych pokoi (`roomShortageMessage`) i dodatki z limitem (`addonProblemMessage`). Front wkleja treść błędu do zdania w języku gościa: „无法保存您的报名：Zapisy na to wydarzenie są już zamknięte。请重试。” (`PublicFunnel.tsx:1208`), „无法发起付款。 Płatność kartą nie jest teraz dostępna…” (`ManagePayments.tsx:188`), „无法保存更改… (Nocleg nie może być teraz zmieniony…)” (`ManageRegistration.tsx:165`). Dotyczy to tak samo EN, IT i KO. Lista 24 komunikatów z tłumaczeniem EN i ZH jest w `23-zh-maile-poprawki.json`. Najprostsza naprawa: API zwraca stały `code`, a front ma klucze locale; drugi wariant — API wybiera tekst wg `dto.locale` / `reg.locale`, jak już robi dla pokoi i dodatków.

## 8. Pozostałe strony

| Strona | Stan zh |
|---|---|
| Ekran na żywo `/live/<slug>` | tylko EN (domyślnie) i PL — parametr `?lang=`; zh nie ma. Ekran jest wyświetlany na rzutniku organizatora, więc to świadome ograniczenie |
| Podgląd linku (WhatsApp, WeChat itd.) | robot nie ma języka: podgląd jest w języku z pola „Język podglądu” albo w pierwszym języku eventu (dziś polski). Po włączeniu zh dojdzie tylko `og:locale:alternate = zh_CN`. Uwaga: WeChat nie czyta Open Graph tak jak WhatsApp — pokaże tytuł strony i zwykle brak obrazka |
| Strona zgłoszenia `/z/<token>` | komplet zh (dane, harmonogram, wpłaty, płatność kartą, zmiana noclegu); przełącznik bierze języki eventu |
| „Zaproś gościa” `/g/<token>`, zaproszenie `/i/<token>` | komplet zh w interfejsie; maile — patrz 5 |
| Lista wydarzeń `/` | tylko PL / EN (brak przełącznika) |
| Recepcja `/recepcja` | sekcja `desk.*` w `zh.json` jest po angielsku (116 kluczy) — panel pomocnika zostaje PL / EN, poza zakresem |
| Panel admina | po polsku — poza zakresem |

## 9. Zmiany w kodzie

### Konieczne przed włączeniem ZH

1. **`app/src/locales/zh.json`** — zastosować `docs/23-zh-locale-poprawki.json` (klucz → `ma_byc`). Najważniejsze: etykiety i przykłady pól imienia i nazwiska (alfabet łaciński), „零钱” → „正好的金额”, 订金 → 定金. To zmiana danych, nie logiki.
2. **Treść eventu w panelu** — wpisać chińskie teksty z `docs/23-zh-tresc-eventu-uim.md` i nanieść poprawki landingu (`docs/23-zh-landing-poprawki.json`). Bez tego gość ZH zobaczy nazwę, opis, pokoje i gości specjalnych po angielsku (zapas `zh → en → pl` działa, nic się nie psuje).
3. **Maile „Zaproś gościa”** — albo dodać język do `inviteEmail` (`notifications.service.ts`, funkcja ok. linii 216) i przekazywać `locale` zgłoszenia zapraszającego w `guest-invites.service.ts:134` oraz `invitations.service.ts:524, 548, 844, 963`, albo na czas zapisów wyłączyć „Zaproś gościa” w evencie. Dziś zaproszony przez gościa z zagranicy dostaje mail po polsku.
4. **Dostępność z Chin** — poprosić jedną osobę w Chinach kontynentalnych (bez VPN) o otwarcie `https://rejestracja.icpemission.pl/r/united-in-mission` i przejście do płatności. Jeżeli strona długo jest biała: `app/index.html:34–39` — ładować Google Fonts nieblokująco albo lokalnie. Nie da się tego sprawdzić z piaskownicy.

### Zalecane

5. **`app/src/index.css` + `landing.css`** — reguły `html:lang(zh)` z punktu 3 (czcionki, `line-break: strict`).
6. **`notifications.service.ts`** — zastosować `docs/23-zh-maile-poprawki.json` (11 fragmentów) oraz 3 fragmenty w `shared/src/pricing.ts`, `shared/src/addons.ts` (+ lustro `api/src/_shared/`).
7. **Błędy API w języku gościa** — `registrations.service.ts:127, 132, 191, 195, 203, 220, 222, 648`, `online-payments.service.ts:338–345, 357–359, 366, 386, 418, 448, 456`: kod błędu + klucze locale albo tekst wg `locale` (tłumaczenia gotowe).
8. **Podpowiedź pod polami imienia i nazwiska** — nowy klucz `applicant.name_hint` w `Step0Applicant.tsx` (pod siatką imię / nazwisko) i w `Step1Participants.tsx` (pod polem „姓名”); tekst w punkcie 3. Po dodaniu można skrócić etykiety do „名” / „姓”.
9. **Pole „tag” typu pokoju** (`EventEditForm.tsx:71, 361, 503`; wyświetlane w `Step3Room.tsx:259`) — zwykły tekst bez języków: gość ZH widzi „Bardzo ograniczona liczba”. Zmienić na mapę językową jak nazwa pokoju albo — doraźnie — wyczyścić pole w evencie (liczbę wolnych pokoi i tak pokazuje licznik).
10. **Linki zgód `/rodo` i `/regulamin`** (`Step4Options.tsx:453, 490`) — w aplikacji nie ma takich tras (`App.tsx`: nieznany adres → `/`), więc kliknięcie w „GDPR” albo „条款” w kroku zgód przenosi gościa na listę wydarzeń, w środku formularza. Dotyczy wszystkich języków. Sprawdzić reguły przekierowań w panelu Render (`icpe-frontend`); jeśli ich nie ma — podpiąć właściwe adresy dokumentów i otwierać je w nowej karcie (`target="_blank"`).
11. **`formatDateRange`** (`app/src/lib/utils.ts:19`) — dla `zh` (i `ko`) zwracać `2027年8月22日–27日` zamiast `8月22日 – 2027年8月27日`; analogicznie `linkPreviewDateRange` (`shared/src/linkPreview.ts:192`) i `whenOf` (`leads.service.ts:290`).

### Kosmetyka

12. `Step0Applicant.tsx:75` — przykład telefonu z klucza locale zamiast `+48 600 000 000`.
13. `notifications.service.ts` `scheduleLines` — dla zh dwukropek pełnej szerokości po nazwie raty („定金：…”).
14. `InviteConfirm.tsx:598` — przecinek po imieniu z klucza locale (dla zh „，”); `EventLanding.tsx:709` — łącznik listy pokoi „、” dla zh.
15. `app/src/lib/countries.ts:7` — dopisać HK, TW, SG, MY do częstych krajów, gdy zh jest włączony (albo zostawić — lista alfabetyczna działa).
16. `PublicHome.tsx` — przełącznik języka na liście wydarzeń (dziś PL / EN).
17. Tytuły progów cenowych („Early bird”, „Pre-Summer”, „Regular”) i plakietka „ICPE Mission Polska” to pojedyncze teksty bez języków — zostają po angielsku / polsku we wszystkich wersjach (dla progów to zalecane; patrz `23-zh-tresc-eventu-uim.md`).
18. Stripe: rozważyć chińskie metody płatności (Alipay / WeChat Pay / UnionPay) — decyzja biznesowa.

## 10. Czego nie udało się sprawdzić

- **Aktualnych danych produkcyjnych w całości.** Publiczne API udało się odczytać tylko przez WebFetch, który oddaje streszczenia i podał kopie z 17.12.2026 (17:23 i 17:46 UTC) — sprzed wdrożenia cennika kartowego. Krótkie pola (nazwy, pokoje, progi, raty, diety, języki) są odczytane dokładnie; długie teksty (opis eventu, notki gości) znam tylko w streszczeniu — w pliku z treścią użyłem brzmienia z broszury i z pliku landingu i oznaczyłem to. Bezpośrednie pobranie (`curl`) jest zablokowane w obu piaskownicach.
- **Wyglądu strony po chińsku w przeglądarce** (czcionki, łamanie, nagłówki) — ocena z kodu i CSS, bez zrzutów ekranu.
- **Dostępności z Chin kontynentalnych** (Render, Google Fonts, Stripe Checkout).
- **Reguł przekierowań Render** dla `/rodo` i `/regulamin`.
- **Znaków tradycyjnych narzędziem OpenCC** — instalacja pakietu została zablokowana przez zabezpieczenia sesji; użyłem równoważnego testu bez instalacji (każdy znak mieści się w zestawie GB2312).
- Pliki zmieniane równolegle przez innego agenta mogły się przesunąć — numery linii w tym raporcie i w `23-zh-maile-poprawki.json` odpowiadają stanowi z chwili odczytu; fragmenty „bylo” są dokładnymi cytatami do wyszukania.
