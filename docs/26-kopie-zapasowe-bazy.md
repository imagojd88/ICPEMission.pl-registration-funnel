# Kopie zapasowe bazy ICPE (rejestracja, panel, formacja)

Stan: przygotowane 18.12.2026. Działa dopiero po wykonaniu kroków z sekcji 2 (jednorazowo, ok. 15 minut).

## 1. Jak to działa

Dwie niezależne warstwy:

| Warstwa | Co daje | Gdzie są dane | Jak długo |
|---|---|---|---|
| **Render: odtwarzanie do punktu w czasie (PITR)** | cofnięcie bazy do dowolnej sekundy | u Rendera, w tym samym regionie co baza | ostatnie 3 dni (workspace Hobby), 7 dni (Pro) |
| **Nasza kopia tygodniowa → Cloudflare R2** | pełny zrzut bazy poza Renderem, zaszyfrowany | bucket R2 `icpe-db-backup` | 8 ostatnich kopii + pierwsza kopia każdego miesiąca przez 12 miesięcy |

Render robi swoje sam (plan bazy jest płatny), nic nie trzeba włączać. Nasza kopia chroni przed tym, czego PITR nie obejmuje: pomyłka wykryta po kilku dniach, awaria albo zablokowanie konta Rendera, skasowanie całej bazy.

**Co robi kopia tygodniowa** (`.github/workflows/db-backup.yml` → `deploy/backup/backup.sh`), w każdą niedzielę o 02:23 UTC:

1. `pg_dump` całej bazy (format custom, skompresowany) w wersji klienta zgodnej z serwerem.
2. **Próbne odtworzenie** zrzutu do czystego Postgresa w tej samej wersji i porównanie listy tabel z produkcją. Jeśli zrzutu nie da się odtworzyć, kopia **nie** jest wysyłana, a job kończy się błędem.
3. Szyfrowanie programem `age`. Na GitHubie jest tylko klucz **publiczny** — GitHub umie zaszyfrować, ale nie umie odszyfrować. Klucz prywatny jest tylko u Jacka.
4. Wysyłka do R2 i sprawdzenie, czy rozmiar w R2 zgadza się z plikiem.
5. Usunięcie starych kopii wg reguły retencji (`deploy/backup/prune.py`). Kopie młodsze niż 35 dni nie są usuwane nigdy.

Plik w R2: `icpe-db/<rok>/icpe-RRRR-MM-DD_GGMMZ.dump.age` (czas UTC).

**Powiadomienie o błędzie:** GitHub wysyła e-mail, gdy zaplanowany job się nie uda (do osoby, która ostatnio zmieniła harmonogram w pliku workflow). Historia przebiegów: GitHub ▸ repozytorium ▸ Actions ▸ „Kopia bazy”.

**Repozytorium jest publiczne**, więc logi Actions widzi każdy. Skrypt nie wypisuje do logów żadnych danych z bazy — tylko liczbę tabel i rozmiar pliku. Sekrety GitHub maskuje sam.

## 2. Jednorazowa konfiguracja (Jacek)

### 2.1. Klucz szyfrujący (na Macu)

```bash
brew install age libpq   # age musi być 1.3+ (klucz postkwantowy age1pq1…)
age-keygen -o ~/icpe-backup-key.txt
```

Program wypisze linię `Public key: age1…` — to klucz publiczny (do GitHuba, krok 2.4).

Plik `~/icpe-backup-key.txt` to **klucz prywatny**. Bez niego żadnej kopii nie da się odczytać:
- zapisz jego treść w menedżerze haseł (np. notatka „ICPE — klucz kopii bazy”),
- najlepiej też wydrukuj i schowaj,
- nie wrzucaj go do repo ani na GitHuba.

### 2.2. Bucket w Cloudflare R2

Cloudflare ▸ R2 ▸ **Create bucket**:
- nazwa: `icpe-db-backup` (osobny bucket — NIE ten z filmami kursów),
- lokalizacja: **Jurisdiction: European Union** (dane osobowe gości zostają w UE). Wtedy adres API ma postać `https://<ACCOUNT_ID>.eu.r2.cloudflarestorage.com` i trzeba go wpisać w sekret `BACKUP_R2_ENDPOINT`.

Opcjonalnie (zalecane): bucket ▸ Settings ▸ **Bucket lock rules** ▸ reguła dla całego bucketu „30 dni”. Wtedy nawet ktoś, kto przejmie klucz R2, nie skasuje kopii z ostatniego miesiąca. Skrypt i tak nie usuwa kopii młodszych niż 35 dni, więc reguła mu nie przeszkadza.

### 2.3. Token R2 tylko do tego bucketu

R2 ▸ **Manage API tokens** ▸ Create API token:
- uprawnienia: **Object Read & Write**,
- zakres: **Apply to specific buckets only** ▸ `icpe-db-backup`,
- zapisz **Access Key ID** i **Secret Access Key** (sekret widać tylko raz).

### 2.4. Adres bazy z Rendera

Render ▸ `icpe-db` ▸ Info (Connections) ▸ **External Database URL** — skopiuj (zaczyna się od `postgresql://`, host kończy się na `.render.com`).

W tym samym miejscu sprawdź **Access Control**: musi dopuszczać połączenia spoza Rendera (domyślnie `0.0.0.0/0`). Jeśli lista jest zawężona do konkretnych adresów, job z GitHuba nie połączy się z bazą.

### 2.5. Sekrety w GitHubie

GitHub ▸ repozytorium `ICPEMission.pl-registration-funnel` ▸ Settings ▸ Secrets and variables ▸ Actions ▸ **New repository secret**:

| Sekret | Wartość |
|---|---|
| `BACKUP_DATABASE_URL` | External Database URL z kroku 2.4 |
| `BACKUP_AGE_RECIPIENT` | klucz publiczny `age1…` z kroku 2.1 |
| `BACKUP_R2_ACCOUNT_ID` | Cloudflare ▸ R2 ▸ Overview ▸ Account ID (ten sam co dla filmów) |
| `BACKUP_R2_BUCKET` | `icpe-db-backup` |
| `BACKUP_R2_ACCESS_KEY_ID` | z kroku 2.3 |
| `BACKUP_R2_SECRET_ACCESS_KEY` | z kroku 2.3 |
| `BACKUP_R2_ENDPOINT` | tylko dla bucketu UE: `https://<ACCOUNT_ID>.eu.r2.cloudflarestorage.com` |

### 2.6. Pierwsze uruchomienie

GitHub ▸ Actions ▸ **Kopia bazy** ▸ Run workflow. Po 2–4 minutach przebieg ma być zielony, a w R2 ma się pojawić plik `icpe-db/2026/icpe-….dump.age`.

Potem sprawdź, że kopię da się odczytać: pobierz plik z R2 (bucket ▸ plik ▸ Download) i w Terminalu:

```bash
cd "/Users/jacekdudzic/Documents/Claude/Projects/ICPEMission.pl registration funnel"
bash deploy/backup/restore.sh sprawdz ~/Downloads/icpe-….dump.age ~/icpe-backup-key.txt
```

Ma się wypisać data kopii i lista tabel. To jedyny krok, który sprawdza klucz prywatny — GitHub go nie ma, więc nie może tego zrobić sam. Warto to powtarzać raz na kwartał.

## 3. Odtwarzanie — co zrobić, gdy coś zginęło

**Najpierw zatrzymaj szkody:** jeśli coś kasuje dane (błąd, pomyłka), wstrzymaj `icpe-api` (Render ▸ icpe-api ▸ Suspend), żeby nie dopisywało nowych zmian.

### A. Pomyłka sprzed najwyżej 3 dni → Render PITR (najlepsza opcja)

Render ▸ `icpe-db` ▸ **Recovery** ▸ Point-in-Time Recovery ▸ Restore database ▸ wybierz moment tuż przed pomyłką. Render tworzy **nową** bazę obok obecnej (obecna zostaje nietknięta). Sprawdź w nowej bazie, czy dane są, potem przełącz na nią `icpe-api` (zmienna `DATABASE_URL`) — przy tym kroku warto poprosić o pomoc support Rendera albo sesję Claude, bo `render.yaml` wiąże API z bazą po nazwie `icpe-db`.

### B. Pomyłka starsza albo baza / konto Rendera niedostępne → nasza kopia z R2

1. Pobierz z R2 właściwy plik (ostatni sprzed pomyłki).
2. Utwórz nową, pustą bazę PostgreSQL (Render ▸ New ▸ PostgreSQL, ta sama wersja lub nowsza) i skopiuj jej External Database URL.
3. Odtwórz:
   ```bash
   bash deploy/backup/restore.sh odtworz <plik.dump.age> ~/icpe-backup-key.txt "<adres nowej bazy>"
   ```
   Skrypt pokaże adres bazy docelowej i poprosi o wpisanie `TAK`. Odtwarzanie idzie w jednej transakcji: jeśli coś się nie uda, baza docelowa zostaje bez zmian.
4. Przełącz `icpe-api` na nową bazę (jak w A).

Utracone są zmiany od chwili kopii do awarii. Płatności z tego okresu da się odtworzyć z paneli Tpay i Stripe, zgłoszenia — z maili potwierdzeń.

### C. Trzeba odzyskać tylko kilka rekordów

Odtwórz kopię (albo jedną tabelę: tryb `tabela`) do **roboczej** bazy, nie do produkcji, i stamtąd przenieś potrzebne wiersze:

```bash
bash deploy/backup/restore.sh tabela <plik.dump.age> ~/icpe-backup-key.txt "<adres roboczej bazy>" Registration
```

Nazwy tabel pokazuje tryb `sprawdz`.

## 4. Czego kopia bazy NIE obejmuje

- **Zmiennych środowiskowych z Rendera** (hasło admina, sekrety JWT, klucze Tpay / Stripe / Resend / R2, PostHog). Trzymaj ich kopię w menedżerze haseł — bez nich nowe API nie wystartuje z odtworzoną bazą.
- **Filmów kursów** — są w R2 (bucket kursów); Jacek ma też oryginały.
- **Kodu** — jest na GitHubie.

Zdjęcia i pliki wgrywane w panelu są w bazie (kolumny `data`), więc są w kopii.

## 5. Zmiany

- **Częstotliwość:** linia `cron` w `.github/workflows/db-backup.yml`. Codziennie: `"23 2 * * *"`. Zalecane na okres zapisów i płatności United In Mission (od 16.01.2027), bo PITR Rendera sięga tylko 3 dni wstecz. Retencja działa bez zmian (przy codziennych kopiach zostaje ok. 35 ostatnich dni + po jednej na miesiąc).
- **Retencja:** parametry `--keep-last`, `--keep-monthly`, `--min-age-days` w `prune.py`.
- **Wyłączenie:** GitHub ▸ Actions ▸ Kopia bazy ▸ ⋯ ▸ Disable workflow.

## 6. Weryfikacja (18.12.2026)

- Pełny przebieg `backup.sh` na lokalnym PostgreSQL 16 z bazą testową (typ enum, JSON z chińskimi znakami, `bytea`, klucze obce, pusta tabela): zrzut → próbne odtworzenie (tabele: 4, wiersze: 521) → szyfrowanie → wysyłka do atrapy S3 (moto) → sprawdzenie rozmiaru → retencja. Kopia pobrana z atrapy, odszyfrowana i odtworzona do nowej bazy: liczby wierszy, suma MD5 wszystkich `bytea` i tekst chiński identyczne z „produkcją”.
- Odtworzenie drugi raz na tę samą bazę (`--clean`) i odtworzenie jednej tabeli po skasowaniu 100 wierszy — OK. Zły klucz prywatny → czytelny błąd. Odpowiedź inna niż `TAK` → przerwanie bez zmian.
- Ścieżki błędów: brak sekretów, zły klucz publiczny, brak połączenia z bazą, nieudane próbne odtworzenie (kopia nie trafia do R2), inna lista tabel po odtworzeniu (błąd), pusty bucket przy pierwszym uruchomieniu.
- Retencja: testy `prune.py` (mniej niż 8 kopii → nic nie usuwa, kopie < 35 dni zostają, pierwsza kopia miesiąca zostaje przez 12 miesięcy, obce pliki i błędne daty ignorowane).
- `shellcheck` i `actionlint` czysto.
- **Nie testowane:** prawdziwy Docker (piaskownica nie ma dostępu do Docker Hub — kontener testowy był zastąpiony lokalnym klastrem PostgreSQL; na runnerach GitHuba Docker jest standardowo), prawdziwe R2 i prawdziwa baza Rendera — to sprawdzi pierwsze uruchomienie z kroku 2.6.
