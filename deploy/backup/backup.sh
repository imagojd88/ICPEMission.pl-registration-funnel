#!/usr/bin/env bash
# Kopia zapasowa bazy ICPE (PostgreSQL na Renderze) → Cloudflare R2.
# Uruchamiana co tydzień przez .github/workflows/db-backup.yml; da się też odpalić ręcznie.
# Opis, konfiguracja i odtwarzanie: docs/26-kopie-zapasowe-bazy.md
#
# Kroki: pg_dump (format custom) → kontrola spisu treści → próbne odtworzenie do czystego
# Postgresa w Dockerze i porównanie tabel z produkcją → szyfrowanie age (tylko klucz PUBLICZNY
# jest na GitHubie) → wysyłka do R2 i sprawdzenie rozmiaru → usunięcie starych kopii (prune.py).
#
# Zmienne:
#   DATABASE_URL          (wymagane) zewnętrzny adres bazy z Rendera (External Database URL)
#   BACKUP_AGE_RECIPIENT  (wymagane) klucz publiczny age (age1…)
#   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET  (wymagane, chyba że DRY_RUN_DIR)
#   R2_ENDPOINT           opcjonalnie: bucket z jurysdykcją UE → https://<konto>.eu.r2.cloudflarestorage.com
#   BACKUP_PREFIX         katalog w buckecie (domyślnie icpe-db)
#   VERIFY                1 = próbne odtworzenie w Dockerze (domyślnie 1)
#   PRUNE                 1 = usuwaj stare kopie wg prune.py (domyślnie 1)
#   DRY_RUN_DIR           zamiast wysyłki do R2 zapisz zaszyfrowany plik w tym katalogu (testy)
#   PG_BIN                katalog z pg_dump/pg_restore/psql pasującymi do wersji serwera
set -euo pipefail
umask 077

log()  { printf '[kopia %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
fail() { printf '::error::%s\n' "$*" >&2; exit 1; }

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ -n "${PG_BIN:-}" ] && export PATH="$PG_BIN:$PATH"

: "${DATABASE_URL:?brak DATABASE_URL (sekret BACKUP_DATABASE_URL w GitHubie)}"
: "${BACKUP_AGE_RECIPIENT:?brak BACKUP_AGE_RECIPIENT (klucz publiczny age1…)}"
case "$BACKUP_AGE_RECIPIENT" in age1*) ;; *) fail "BACKUP_AGE_RECIPIENT nie wygląda na klucz publiczny age (age1…)";; esac
PREFIX="${BACKUP_PREFIX:-icpe-db}"
VERIFY="${VERIFY:-1}"
PRUNE="${PRUNE:-1}"
if [ -z "${DRY_RUN_DIR:-}" ]; then
  for v in R2_ACCOUNT_ID R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY R2_BUCKET; do
    [ -n "${!v:-}" ] || fail "brak $v (sekret w GitHubie)"
  done
fi

# Render wymaga SSL przy połączeniach z zewnątrz.
case "$DATABASE_URL" in *sslmode=*) ;; *\?*) DATABASE_URL="$DATABASE_URL&sslmode=require";; *) DATABASE_URL="$DATABASE_URL?sslmode=require";; esac
case "$DATABASE_URL" in *@localhost*|*@127.0.0.1*) DATABASE_URL="${DATABASE_URL/sslmode=require/sslmode=prefer}";; esac

WORK="$(mktemp -d)"
CONTAINER=""
cleanup() {
  [ -n "$CONTAINER" ] && docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

# ── 0. age ≥ 1.3 dla kluczy postkwantowych (age1pq1…) ────────
# Ubuntu ma age 1.1, które nie zna kluczy age1pq1 (domyślnych w nowym age-keygen na Macu).
# Na runnerze GitHuba pobieramy oficjalne wydanie z przypiętą sumą SHA-256.
AGE_VERSION="v1.3.1"
AGE_SHA256_LINUX_AMD64="bdc69c09cbdd6cf8b1f333d372a1f58247b3a33146406333e30c0f26e8f51377"
AGE_BIN="age"
age_supports_pq() { grep -Eq '^v?(1\.([3-9]|[1-9][0-9])|[2-9])' <<<"$("$1" --version 2>/dev/null)"; }
case "$BACKUP_AGE_RECIPIENT" in
  age1pq1*)
    if ! age_supports_pq age; then
      if [ "${GITHUB_ACTIONS:-}" = "true" ] && [ "$(uname -sm)" = "Linux x86_64" ]; then
        AGE_DIR="$WORK/age-dl"; mkdir -p "$AGE_DIR"
        curl -fsSL --retry 3 -o "$AGE_DIR/age.tgz" \
          "https://github.com/FiloSottile/age/releases/download/$AGE_VERSION/age-$AGE_VERSION-linux-amd64.tar.gz" \
          || fail "nie udało się pobrać age $AGE_VERSION"
        echo "$AGE_SHA256_LINUX_AMD64  $AGE_DIR/age.tgz" | sha256sum -c --quiet - || fail "zła suma kontrolna pobranego age — przerwano"
        tar -xzf "$AGE_DIR/age.tgz" -C "$AGE_DIR"
        AGE_BIN="$AGE_DIR/age/age"
      else
        fail "klucz age1pq1… wymaga age w wersji 1.3 lub nowszej (Mac: brew upgrade age)"
      fi
    fi
    age_supports_pq "$AGE_BIN" || fail "age $("$AGE_BIN" --version) nie obsługuje kluczy age1pq1…"
    ;;
esac
log "age $("$AGE_BIN" --version)"

# ── 1. Wersje ────────────────────────────────────────────────
SERVER_NUM="$(psql "$DATABASE_URL" -XAtc 'show server_version_num')" || fail "nie mogę połączyć się z bazą (adres, hasło albo Access Control w Renderze)"
SERVER_MAJOR=$(( SERVER_NUM / 10000 ))
CLIENT_MAJOR="$(pg_dump --version | sed -E 's/[^0-9]*([0-9]+).*/\1/')"
log "serwer PostgreSQL $SERVER_MAJOR, pg_dump $CLIENT_MAJOR"
[ "$CLIENT_MAJOR" -ge "$SERVER_MAJOR" ] || fail "pg_dump $CLIENT_MAJOR jest starszy niż serwer $SERVER_MAJOR — zainstaluj postgresql-client-$SERVER_MAJOR"

STAMP="$(date -u +%Y-%m-%d_%H%MZ)"
NAME="icpe-$STAMP.dump"
DUMP="$WORK/$NAME"

# ── 2. Zrzut ─────────────────────────────────────────────────
log "zrzut bazy…"
pg_dump "$DATABASE_URL" --format=custom --compress=6 --no-owner --no-acl --file="$DUMP"
pg_restore --list "$DUMP" >/dev/null || fail "zrzut jest uszkodzony (pg_restore --list)"
DUMP_BYTES=$(stat -c %s "$DUMP" 2>/dev/null || stat -f %z "$DUMP")
log "zrzut gotowy: $(( DUMP_BYTES / 1024 )) KB"

# Liczby wierszy w tabelach schematu public (dokładne count(*), baza jest mała).
count_rows() {  # $1 = adres bazy → linie "tabela<TAB>liczba"
  psql "$1" -XAt -F $'\t' <<'SQL'
select table_name,
       (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
from information_schema.tables
where table_schema = 'public' and table_type = 'BASE TABLE'
order by 1;
SQL
}

# ── 3. Próbne odtworzenie ────────────────────────────────────
if [ "$VERIFY" = "1" ]; then
  log "próbne odtworzenie do czystego postgres:$SERVER_MAJOR…"
  PW="$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')"
  CONTAINER="icpe-restore-test-$$"
  docker run -d --name "$CONTAINER" -e POSTGRES_PASSWORD="$PW" -e POSTGRES_DB=restore \
    -p 127.0.0.1::5432 "postgres:$SERVER_MAJOR" >/dev/null
  PORT="$(docker port "$CONTAINER" 5432/tcp | head -1 | sed 's/.*://')"
  TEST_URL="postgresql://postgres:$PW@127.0.0.1:$PORT/restore?sslmode=disable"
  for _ in $(seq 1 60); do psql "$TEST_URL" -XAtc 'select 1' >/dev/null 2>&1 && break; sleep 1; done
  psql "$TEST_URL" -XAtc 'select 1' >/dev/null 2>&1 || fail "testowy Postgres nie wystartował"

  pg_restore --no-owner --no-acl --exit-on-error --single-transaction -d "$TEST_URL" "$DUMP" \
    || fail "zrzut NIE daje się odtworzyć — kopia nie zostanie wysłana"

  count_rows "$DATABASE_URL" | LC_ALL=C sort > "$WORK/prod.tsv"
  count_rows "$TEST_URL"     | LC_ALL=C sort > "$WORK/restored.tsv"
  cut -f1 "$WORK/prod.tsv"     > "$WORK/prod.tables"
  cut -f1 "$WORK/restored.tsv" > "$WORK/restored.tables"
  if ! diff -q "$WORK/prod.tables" "$WORK/restored.tables" >/dev/null; then
    diff "$WORK/prod.tables" "$WORK/restored.tables" >&2 || true
    fail "po odtworzeniu brakuje tabel albo są nadmiarowe"
  fi
  TABLES=$(wc -l < "$WORK/restored.tables" | tr -d ' ')
  ROWS=$(awk -F'\t' '{s+=$2} END {print s+0}' "$WORK/restored.tsv")
  [ "$TABLES" -gt 0 ] || fail "odtworzona baza nie ma żadnej tabeli"
  [ "$ROWS" -gt 0 ]   || fail "odtworzona baza nie ma żadnego wiersza"
  # Między zrzutem a liczeniem mogły wpaść nowe zgłoszenia — różnica w paru wierszach to nie błąd.
  # Dane w logach GitHuba są publiczne (repo publiczne): tylko nazwy tabel i różnice, bez treści.
  LC_ALL=C join -t $'\t' "$WORK/prod.tsv" "$WORK/restored.tsv" | awk -F'\t' '
    { d=$2-$3; if (d<0) d=-d; lim=($2*0.02>5)?$2*0.02:5; if (d>lim) printf "::warning::tabela %s: produkcja %s, kopia %s\n", $1, $2, $3 }'
  log "odtworzenie OK (tabele: $TABLES, wiersze: $ROWS)"
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; CONTAINER=""
else
  log "próbne odtworzenie pominięte (VERIFY=0)"
fi

# ── 4. Szyfrowanie ───────────────────────────────────────────
ENC="$DUMP.age"
"$AGE_BIN" --encrypt --recipient "$BACKUP_AGE_RECIPIENT" --output "$ENC" "$DUMP"
rm -f "$DUMP"
ENC_BYTES=$(stat -c %s "$ENC" 2>/dev/null || stat -f %z "$ENC")
KEY="$PREFIX/${STAMP:0:4}/$NAME.age"
log "zaszyfrowano: $KEY ($(( ENC_BYTES / 1024 )) KB)"

# ── 5. Wysyłka ───────────────────────────────────────────────
if [ -n "${DRY_RUN_DIR:-}" ]; then
  mkdir -p "$DRY_RUN_DIR/$(dirname "$KEY")"
  cp "$ENC" "$DRY_RUN_DIR/$KEY"
  log "DRY_RUN: zapisano do $DRY_RUN_DIR/$KEY"
  if [ "$PRUNE" = "1" ]; then
    (cd "$DRY_RUN_DIR" && find "$PREFIX" -type f | sort) | python3 "$HERE/prune.py" --today "$(date -u +%F)" > "$WORK/delete.txt"
    while IFS= read -r k; do [ -n "$k" ] && rm -f "$DRY_RUN_DIR/$k" && log "usunięto starą kopię $k"; done < "$WORK/delete.txt"
  fi
  exit 0
fi

export AWS_ACCESS_KEY_ID="$R2_ACCESS_KEY_ID" AWS_SECRET_ACCESS_KEY="$R2_SECRET_ACCESS_KEY" AWS_DEFAULT_REGION=auto
# Nowsze aws-cli dopisują sumy kontrolne, których R2 nie zawsze przyjmuje.
export AWS_REQUEST_CHECKSUM_CALCULATION=WHEN_REQUIRED AWS_RESPONSE_CHECKSUM_VALIDATION=WHEN_REQUIRED
ENDPOINT="${R2_ENDPOINT:-https://$R2_ACCOUNT_ID.r2.cloudflarestorage.com}"
s3() { aws --endpoint-url "$ENDPOINT" "$@"; }

log "wysyłka do R2…"
s3 s3 cp "$ENC" "s3://$R2_BUCKET/$KEY" --only-show-errors --content-type application/octet-stream
REMOTE_BYTES="$(s3 s3api head-object --bucket "$R2_BUCKET" --key "$KEY" --query ContentLength --output text)"
[ "$REMOTE_BYTES" = "$ENC_BYTES" ] || fail "rozmiar w R2 ($REMOTE_BYTES) różni się od lokalnego ($ENC_BYTES)"
log "w R2: s3://$R2_BUCKET/$KEY"

# ── 6. Retencja ──────────────────────────────────────────────
if [ "$PRUNE" = "1" ]; then
  s3 s3api list-objects-v2 --bucket "$R2_BUCKET" --prefix "$PREFIX/" --query 'Contents[].Key' --output text \
    | tr '\t' '\n' | grep -v '^None$' | sort > "$WORK/keys.txt" || true
  python3 "$HERE/prune.py" --today "$(date -u +%F)" < "$WORK/keys.txt" > "$WORK/delete.txt"
  while IFS= read -r k; do
    [ -n "$k" ] || continue
    if s3 s3 rm "s3://$R2_BUCKET/$k" --only-show-errors; then log "usunięto starą kopię $k"
    else printf '::warning::nie udało się usunąć %s (np. blokada bucketu) — kopia zostaje\n' "$k"; fi
  done < "$WORK/delete.txt"
  log "kopii w R2: $(( $(wc -l < "$WORK/keys.txt") - $(grep -c . "$WORK/delete.txt" || true) ))"
fi

if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
  {
    echo "### Kopia bazy ICPE — OK"
    echo "- plik: \`$KEY\` ($(( ENC_BYTES / 1024 )) KB, zaszyfrowany age)"
    [ "$VERIFY" = "1" ] && echo "- próbne odtworzenie: OK (tabele: $TABLES)"
  } >> "$GITHUB_STEP_SUMMARY"
fi
log "gotowe"
