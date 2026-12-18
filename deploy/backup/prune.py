#!/usr/bin/env python3
"""Retencja kopii bazy ICPE w R2.

Czyta klucze obiektów (po jednym w linii) ze standardowego wejścia i wypisuje te do usunięcia.

Zostają:
  * ostatnie --keep-last kopii (domyślnie 8 ≈ 2 miesiące co tydzień),
  * pierwsza kopia każdego miesiąca z ostatnich --keep-monthly miesięcy (domyślnie 12),
  * każda kopia młodsza niż --min-age-days dni (domyślnie 35; zgodne z blokadą bucketu 30 dni).
Pliki o nazwie spoza wzorca icpe-RRRR-MM-DD_GGMMZ.dump.age nigdy nie są usuwane.
Gdy rozpoznanych kopii jest mniej niż --keep-last, nic nie jest usuwane.
"""
import argparse
import datetime as dt
import re
import sys

PATTERN = re.compile(r"(?:^|/)icpe-(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})Z\.dump\.age$")


def plan(keys, today, keep_last=8, keep_monthly=12, min_age_days=35):
    dated = []
    for k in keys:
        k = k.strip()
        m = PATTERN.search(k)
        if not m:
            continue
        y, mo, d, h, mi = map(int, m.groups())
        try:
            when = dt.datetime(y, mo, d, h, mi)
        except ValueError:
            continue
        dated.append((when, k))
    if len(dated) < keep_last:
        return []
    dated.sort()
    keep = {k for _, k in dated[-keep_last:]} if keep_last > 0 else set()

    # pierwsza kopia w każdym z ostatnich keep_monthly miesięcy (licząc bieżący)
    first_of_month = {}
    for when, k in dated:
        first_of_month.setdefault((when.year, when.month), k)
    months = []
    y, m = today.year, today.month
    for _ in range(keep_monthly):
        months.append((y, m))
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    keep |= {first_of_month[ym] for ym in months if ym in first_of_month}

    cutoff = dt.datetime.combine(today, dt.time()) - dt.timedelta(days=min_age_days)
    keep |= {k for when, k in dated if when >= cutoff}
    return [k for _, k in dated if k not in keep]


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--today", required=True, help="RRRR-MM-DD (UTC)")
    p.add_argument("--keep-last", type=int, default=8)
    p.add_argument("--keep-monthly", type=int, default=12)
    p.add_argument("--min-age-days", type=int, default=35)
    a = p.parse_args()
    today = dt.date.fromisoformat(a.today)
    for k in plan(sys.stdin.read().splitlines(), today, a.keep_last, a.keep_monthly, a.min_age_days):
        print(k)


if __name__ == "__main__":
    main()
