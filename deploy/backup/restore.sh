#!/usr/bin/env bash
# Odtworzenie kopii bazy ICPE z pliku pobranego z R2 (…/icpe-RRRR-MM-DD_GGMMZ.dump.age).
# Opis całej procedury: docs/26-kopie-zapasowe-bazy.md
#
# Użycie:
#   restore.sh sprawdz  <plik.dump.age> <klucz-prywatny.txt>
#       → odszyfrowuje i pokazuje spis tabel w kopii (nic nie zapisuje do żadnej bazy)
#   restore.sh odtworz  <plik.dump.age> <klucz-prywatny.txt> <ADRES_BAZY_DOCELOWEJ>
#       → wgrywa kopię do wskazanej bazy (najlepiej NOWEJ, pustej — np. nowa baza na Renderze).
#         Istniejące tabele o tych samych nazwach są zastępowane. Całość w jednej transakcji:
#         przy błędzie baza docelowa zostaje bez zmian.
#   restore.sh tabela   <plik.dump.age> <klucz-prywatny.txt> <ADRES_BAZY_DOCELOWEJ> <NazwaTabeli>
#       → wgrywa tylko jedną tabelę (do bazy roboczej, z której potem przeniesiesz potrzebne wiersze).
#
# Wymaga: age i pg_restore w wersji ≥ wersji serwera z kopii (Mac: brew install age libpq).
set -euo pipefail
umask 077

die() { echo "BŁĄD: $*" >&2; exit 1; }
[ $# -ge 3 ] || { sed -n '2,20p' "$0"; exit 1; }
MODE="$1"; FILE="$2"; KEYFILE="$3"; TARGET="${4:-}"; TABLE="${5:-}"
[ -f "$FILE" ] || die "nie ma pliku $FILE"
[ -f "$KEYFILE" ] || die "nie ma pliku z kluczem $KEYFILE"
command -v age >/dev/null || die "brak programu age (Mac: brew install age)"
if ! command -v pg_restore >/dev/null; then
  for d in /opt/homebrew/opt/libpq/bin /usr/local/opt/libpq/bin; do [ -x "$d/pg_restore" ] && PATH="$d:$PATH"; done
  command -v pg_restore >/dev/null || die "brak pg_restore (Mac: brew install libpq)"
fi

WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
DUMP="$WORK/kopia.dump"
case "$FILE" in
  *.age) age --decrypt --identity "$KEYFILE" --output "$DUMP" "$FILE" || die "nie udało się odszyfrować (zły klucz?)";;
  *)     cp "$FILE" "$DUMP";;
esac
pg_restore --list "$DUMP" > "$WORK/toc.txt" || die "plik kopii jest uszkodzony albo pg_restore jest za stary"
echo "Kopia: $(grep -m1 'Archive created at' "$WORK/toc.txt" | sed 's/^; *//')"
echo "Wersja serwera w kopii: $(grep -m1 'Dumped from database version' "$WORK/toc.txt" | sed 's/.*version: *//')"
echo "Tabel: $(grep -c ' TABLE DATA ' "$WORK/toc.txt")"

case "$MODE" in
  sprawdz)
    grep ' TABLE DATA ' "$WORK/toc.txt" | awk '{print "  - " $(NF-1)}'
    exit 0;;
  odtworz|tabela) ;;
  *) die "nieznany tryb $MODE (sprawdz | odtworz | tabela)";;
esac
[ -n "$TARGET" ] || die "podaj adres bazy docelowej"
[ "$MODE" = "tabela" ] && [ -z "$TABLE" ] && die "podaj nazwę tabeli"

HOSTDB="$(printf '%s' "$TARGET" | sed -E 's#^[a-z]+://([^@]*@)?##; s#\?.*##')"
echo
echo "Baza docelowa: $HOSTDB"
if [ "$MODE" = "odtworz" ]; then
  echo "Tabele z kopii ZASTĄPIĄ tabele o tych samych nazwach w tej bazie."
else
  echo "Tabela $TABLE z kopii ZASTĄPI tabelę o tej nazwie w tej bazie."
fi
read -r -p "Wpisz TAK, aby kontynuować: " OK
[ "$OK" = "TAK" ] || { echo "Przerwano."; exit 1; }

ARGS=(--no-owner --no-acl --clean --if-exists --exit-on-error --single-transaction -d "$TARGET")
[ "$MODE" = "tabela" ] && ARGS+=(--table="$TABLE")
pg_restore "${ARGS[@]}" "$DUMP"
echo "Gotowe."
