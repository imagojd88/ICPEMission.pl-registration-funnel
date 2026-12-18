# 23 — United In Mission: chińskie teksty do wpisania w panelu

Wydarzenie produkcyjne `united-in-mission`. Wartości „obecnie” pochodzą z publicznego API (`GET https://icpe-api.onrender.com/r/united-in-mission` i `…/config`), odczytanego 18.12.2026 przez WebFetch — narzędzie oddało kopie z **17.12.2026, 17:23 i 17:46 UTC** i streszcza długie teksty. Pola krótkie są przepisane dokładnie; przy polach długich (opis, notki gości) angielski tekst w kolumnie „EN” pochodzi z broszury / pliku landingu w repozytorium i jest oznaczony gwiazdką (*) — przed wklejeniem porównaj go z tym, co widzisz w panelu.

Zasady zapisu: chiński uproszczony, zwrot 您, nazwy własne bez tłumaczenia (ICPE Mission, United In Mission, h2o, Kiczyce), daty `2027年8月22日–27日`, bez spacji między liczbą a klasyfikatorem (`5晚`), spacja przy wyrazach łacińskich. Słowniczek: `docs/23-zh-locale-poprawki.json` → `_slowniczek`.

## A. Edytuj event — zakładka języka treści „ZH”

Najpierw w polu **„Języki strony”** zaznacz **ZH** — dopiero wtedy pojawia się zakładka języka treści ZH (obok PL / EN / IT / KO).

| Pole w panelu | Obecnie (EN) | Do wklejenia (ZH) |
|---|---|---|
| Nazwa eventu | `United In Mission` | `United In Mission` |
| Nadtytuł (nad nazwą eventu) | `International ICPE Mission Retreat` | `ICPE Mission 国际避静` |
| Opis (pokazywany na stronie zapisów) | An international retreat for all ICPE Mission communities, with worship, formation, fellowship and family time. The price covers 5 nights, full board from dinner on the day of arrival to lunch on the day of departure, and use of the swimming pools and sports courts. The organisers assign the rooms and take into account the requests entered in the registration form. (*) | `ICPE Mission 所有团体的国际避静：敬拜赞美、培育、共融与家庭时光。费用包含5晚住宿、一日三餐（自抵达当天的晚餐至离开当天的午餐），以及游泳池和运动场的使用。房间由主办方分配，我们会考虑您在报名表中填写的要求。` |
| Lokalizacja | `h2o Center, ul. Ochabska 133, 43-430 Kiczyce, Poland` | `h2o 会议休闲中心，ul. Ochabska 133, 43-430 Kiczyce, Poland` |
| Typ pokoju 1 — nazwa | `Place in a shared room` | `多人房床位` |
| Typ pokoju 2 — nazwa | `Room for two` | `双人房` |
| Typ pokoju 3 — nazwa | `Single room` | `单人房` |
| Typ pokoju 4 — nazwa | `Private cabin (whole cabin)` | `整栋小木屋` |
| Gość 1 — imię i nazwisko | `Giuseppe & Loredana Schillizzi` | `Giuseppe & Loredana Schillizzi` |
| Gość 1 — opis | Founding members of the Dio Vivente community in Sicily. Since January 2026 Giuseppe has served as Moderator of ICPE Mission. (*) | `西西里 Dio Vivente 团体的创始成员。自2026年1月起，Giuseppe 担任 ICPE Mission 总负责人（Moderator）。` |
| Gość 2 — imię i nazwisko | `Anna & Mario Cappello` | `Anna & Mario Cappello` |
| Gość 2 — opis | Founders of ICPE Mission and of the humanitarian initiative HopeXchange. (*) | `ICPE Mission 及人道援助项目 HopeXchange 的创办人。` |
| Gość 3 — imię i nazwisko | `Mike & Patricia Papenkordt` | `Mike & Patricia Papenkordt` |
| Gość 3 — opis | Mike is a member of the International Council of ICPE Mission. He and his wife live and serve in Germany. (*) | `Mike 是 ICPE Mission 国际委员会成员。他与妻子在德国生活和服务。` |
| Gość 4 — imię i nazwisko | `Cardinal Grzegorz Ryś` | `格热戈日·雷希枢机（Grzegorz Ryś）` |
| Gość 4 — opis | `Archbishop of Kraków` | `克拉科夫总主教。` |
| Gość 5 — imię i nazwisko | `Fr. Alliston Fernandes` | `阿利斯顿·费尔南德斯神父（Fr. Alliston Fernandes）` |
| Gość 5 — opis | Member of the ICPE Mission Priests, he ministered across numerous countries (including Malta and New Zealand) and has been involved in seminarian formation, retreats, healing/prayer sessions, and evangelization events. (*) | `ICPE Mission 司铎团（ICPE Mission Priests）成员，曾在马耳他、新西兰等多个国家服务，参与修生培育、避静、医治祈祷聚会和福传活动。` |
| Program (godzina + punkt) | pusty | — (nic do wpisania) |

Uwagi do tej części:

- **Nazwa eventu zostaje po łacinie** (nazwa własna). W wersji koreańskiej nazwa jest dziś przetłumaczona („선교 안에서 하나 됨”) — to niespójne z zasadą „nazw własnych nie tłumaczymy”; do decyzji właściciela, czy koreańską wyrównać.
- **Nagłówek grupy gości** („Wykładowcy” / „Guest speakers”) jest wybierany z listy i tłumaczy się sam: `主讲嘉宾` (klucz `content.speakers`). Gdyby w panelu był ustawiony własny nagłówek, w zakładce ZH wpisz `主讲嘉宾`.
- **Polska notka kard. Rysia** jest w danych bardzo długa i wygląda na uciętą w połowie zdania (tak ją oddało API) — warto zajrzeć do zakładki PL. Wersja EN to samo „Archbishop of Kraków”.
- Gdy pole ZH zostanie puste, gość widzi wersję EN (a bez niej PL) — nic się nie psuje.

## B. Pola, których dziś NIE da się wpisać po chińsku (brak zakładki ZH)

| Pole | Obecnie | Co widzi gość ZH | Co zrobić |
|---|---|---|---|
| Dopisek („tag”) przy typie pokoju 4 | `Bardzo ograniczona liczba` (zwykły tekst, jeden dla wszystkich języków) | polski tekst w kroku „Pokój” | najprościej wyczyścić pole (liczbę wolnych domków i tak pokazuje licznik); docelowo zmiana w kodzie — audyt, punkt 9.9. Chiński odpowiednik na przyszłość: `数量极少` |
| Nazwy progów cenowych | `Early bird`, `Pre-Summer`, `Regular` (pojedyncze teksty) | po angielsku | **zostawić po angielsku** — rekomendacja niżej |
| Plakietka nad tytułem (stary nagłówek formularza) | `ICPE Mission Polska` | po polsku | zostawić albo zmienić na neutralne `ICPE Mission Poland`; na stronie wydarzenia (landing) plakietka nie jest używana |
| Nazwy rat | `Zadatek`, `II rata`, `Dopłata` | **tłumaczone automatycznie**: `定金`, `第二期`, `尾款` | nic — nie zmieniać polskich nazw (tłumaczenie działa po polskim brzmieniu) |
| Diety | `no_meat`, `vegan`, `gluten_free`, `lactose_free` (klucze) | **automatycznie**: `不含肉类（素食）`, `纯素`, `无麸质`, `不含乳制品` | nic |
| Lista wspólnot | nazwy własne | łacińskie nazwy; nagłówki grup `波兰`, `全球 ICPE`, pozycja `其他` | nic |
| Teksty zgód (RODO, regulamin) | z pliku locale, nie z eventu | `我同意为组织培育避静而处理我的个人数据（GDPR）。` / `我已阅读并接受条款与条件。` | nic w panelu; uwaga na linki `/rodo` i `/regulamin` — audyt, punkt 9.10 |

**Progi cenowe — zostawić czy tłumaczyć?** Zostawić po angielsku. Powody: (1) w broszurze ZH i na stronie wydarzenia są już po angielsku („Early bird 价格截止”), (2) pole nie ma wersji językowych, więc zmiana brzmienia zmieniłaby je wszystkim, (3) to nazwy ofert, które goście będą powtarzać między sobą i w korespondencji z organizatorem. Gdyby kiedyś pole dostało języki: `早鸟价`, `夏前价`, `标准价`.

## C. Dodatki z limitem (Edytuj event ▸ Dodatki z limitem, zakładka ZH)

W kopii publicznych danych z 17.12 dodatków nie było widać. Jeżeli są (albo będą) wstawione z gotowych szablonów, chińskie teksty wpisują się same; do ręcznego wpisania:

| Pole | EN | ZH |
|---|---|---|
| Dostawka — nazwa | `Extra bed` | `加床` |
| Dostawka — opis | Extra beds are available only in hotel rooms and their number is limited. This is a request — the organiser will confirm it once rooms have been allocated. | `加床仅限酒店客房，数量有限。此项为申请，主办方将在分配房间后予以确认。` |
| Łóżeczko — nazwa | `Travel cot for an infant` | `婴儿旅行床` |
| Łóżeczko — opis | Free of charge, bedding included. The number of cots at the venue is limited. | `免费，含床上用品。场地提供的数量有限。` |

## D. Deklaracja udziału w akcji ewangelizacyjnej (nowa funkcja — przygotowywana równolegle)

| Pole | PL | EN | ZH |
|---|---|---|---|
| Etykieta | Chcę wziąć udział w akcji ewangelizacyjnej po rekolekcjach (27–29.08) | I would like to take part in the evangelisation outreach after the retreat (27–29 August) | `我愿意参加避静后的福传行动（8月27日–29日）` |
| Opis pod polem | Deklaracja jest dobrowolna i niczego nie zmienia w cenie. Możesz ją później zmienić albo dopisać się w późniejszym terminie na stronie swojego zgłoszenia. | This is optional and does not change the price. You can change it later, or opt in later, on your registration page. | `自愿选择，不影响费用。之后您可以在自己的报名页面更改，也可以稍后再补报。` |

(Opis PL / EN to propozycja zgodna z tym, co właściciel napisał o tej opcji: wybór dobrowolny, do zmiany później, z możliwością późniejszego dopisania się. Jeśli w panelu wpisano inne brzmienie, ZH trzeba do niego dopasować.)

## E. Strona wydarzenia (Edytuj event ▸ Strona wydarzenia ▸ Język treści: 中文)

Produkcyjna strona wydarzenia MA już teksty chińskie (z pliku `docs/22-landing-united-in-mission.json`) — potwierdza to odczyt API: nadtytuł `ICPE Mission 国际避静`, wstęp `五天的赞美、培育、共融与家庭时光…`. Do zrobienia zostaje naniesienie 22 poprawek z `docs/23-zh-landing-poprawki.json`. Dwie drogi:

1. **Ręcznie** — w edytorze wybierz „Język treści: 中文” i popraw pola wg tabeli (sekcja → pole → nowa wartość).
2. **Importem** — NIE importować `docs/22-landing-united-in-mission.json` w ciemno: import zastępuje wszystkie sekcje we wszystkich językach, a produkcyjna strona mogła być od 17.12 zmieniana w panelu (zdjęcie nagłówka, ks. Alliston). Bezpiecznie: wyeksportować aktualną stronę z panelu, nanieść poprawki na wyeksportowany plik, zaimportować.

| Sekcja | Pole | Nowa wartość (ZH) |
|---|---|---|
| Nagłówek | Data | `2027年8月22日–27日` |
| Nagłówek | Miejsce | `h2o 会议休闲中心 · 波兰基奇采（Kiczyce）` |
| Nagłówek | Wstęp | `五天的敬拜赞美、培育、共融与家庭时光。整个湖畔中心只供我们使用。` |
| O wydarzeniu | Fakt 1 — wartość | `2027年8月22日–27日` |
| Wykładowcy | Osoba 1 — opis | `西西里 Dio Vivente 团体的创始成员。自2026年1月起，Giuseppe 担任 ICPE Mission 总负责人（Moderator）。` |
| Wykładowcy | Osoba 4 — imię | `格热戈日·雷希枢机（Grzegorz Ryś）` |
| Wykładowcy | Osoba 5 — imię | `阿利斯顿·费尔南德斯神父（Fr. Alliston Fernandes）` |
| Wykładowcy | Osoba 5 — opis | `ICPE Mission 司铎团（ICPE Mission Priests）成员，曾在马耳他、新西兰等多个国家服务，参与修生培育、避静、医治祈祷聚会和福传活动。` |
| Miejsce | Lista 1, pozycja 2 | `中心内设餐厅和用餐大厅` |
| Miejsce | Lista 2 — tytuł | `入住须知` |
| Cennik | Lista 2, pozycje 1–4 | `多人房床位：男女分房；家庭成员同住。` · `双人房：供夫妇使用，整间房只住这对夫妇。数量有限：18间。` · `单人房：整间房只住一人。数量有限：4间。` · `整栋小木屋：一个家庭或一个小组独用整栋小木屋（最多10–11个床位）。数量极少：4栋。` |
| Rodziny | Lista 2, pozycja 2 | `报名表中可选择的饮食：不含肉类（素食）、纯素、无麸质、不含乳制品。` |
| Płatności | Wstęp | `支付定金后报名才生效。可在线使用银行卡（Visa、Mastercard）、Apple Pay 或 Google Pay 付款，也可通过银行转账；银行账户信息（包括国际汇款所需的信息）将在提交报名表后提供。` |
| Płatności | Lista, pozycja 1 | `定金恕不退还。` |
| Pytania | „如何报名” — odpowiedź | punkt 2: `自2027年1月16日上午 10:00（CET，北京时间 17:00）起填写报名表：参加者、住宿、饮食。` · punkt 3: `使用银行卡或银行转账支付定金。…` (pełny tekst w pliku poprawek) |
| Pytania | „重要日期” — odpowiedź | sześć wierszy z datami w zapisie `2027年1月16日 10:00（CET）：报名开始` itd. (pełny tekst w pliku poprawek) |
| Po rekolekcjach | Treść | `2027年8月27日–29日（周五至主日），可以在罗兹（Łódź）、克拉科夫或波兰其他地方一起参与福传。详情稍后公布。` |
| Zakończenie (CTA) | Wstęp | `2027年8月22日–27日 · h2o 会议休闲中心 · 波兰基奇采（Kiczyce）` |
| Podgląd linku | Opis (ZH) | `五天的敬拜赞美、培育、共融与家庭时光。整个湖畔中心只供我们使用。` |

Uwaga rzeczowa do tekstu strony: wstęp sekcji „Płatności” wymienia płatność kartą — a w kopii danych z 17.12 jedyną metodą eventu był przelew (`paymentMethods: ["BANK_TRANSFER"]`). Jeżeli płatność kartą została od tego czasu włączona (właściciel potwierdził wdrożenie cennika), wszystko się zgadza; jeśli nie — tekst obiecuje więcej, niż daje formularz, we wszystkich językach.

## F. Kroki w panelu (kolejność)

1. Wdrożyć poprawki `zh.json` (push) — bez tego formularz dalej podpowiada chińskie znaki w polach imienia i nazwiska.
2. **Edytuj event ▸ Języki strony:** zaznacz **ZH**. Zapisz.
3. **Zakładka języka treści ZH:** wklej pola z części A (nazwa, nadtytuł, opis, lokalizacja, 4 typy pokoi, 5 gości). Panel pokazuje przy zakładce liczbę brakujących tłumaczeń — ma zejść do zera (poza programem, który jest pusty).
4. Typ pokoju 4: wyczyść dopisek „Bardzo ograniczona liczba” albo zostaw świadomie (część B).
5. **Dodatki z limitem** i **Deklaracje udziału** (gdy funkcja będzie wdrożona): wpisz ZH z części C i D.
6. **Strona wydarzenia ▸ Język treści 中文:** nanieś poprawki z części E. Zapisz (panel pilnuje wersji strony).
7. **Podgląd:** otwórz `https://rejestracja.icpemission.pl/r/united-in-mission?lang=zh` — przejdź stronę wydarzenia i cały formularz do podsumowania (kraj: 中国 → ceny w USD, `US$…`). Sprawdź krok „Pokój” (nazwy po chińsku) i nagłówek gości (`主讲嘉宾`).
8. Zgłoszenie testowe z chińskim interfejsem: mail potwierdzający po chińsku, strona `/z/<token>`, przycisk płatności kartą → strona Stripe po chińsku. Zgłoszenie testowe potem anulować.
9. Po zapisaniu języków przebudować front (Deploy Hook) — podgląd linku dostanie `og:locale:alternate zh_CN`.
10. Przed ogłoszeniem: przegląd tekstów przez osobę znającą chiński jako język ojczysty (lista miejsc — w raporcie końcowym i w `_bez_zmian_do_decyzji_czlowieka` pliku poprawek landingu).
