/**
 * Stabilne id uczestników przy edycji zgłoszenia (Karta Uczestnika, etap 0 — docs/24-plan-karta-uczestnika.md).
 *
 * Dawniej edycja w panelu i ponowne potwierdzenie zaproszenia kasowały wszystkich uczestników i tworzyły ich od nowa,
 * więc wszystko przypięte do `Participant.id` (paszport, status diety, odcinki podróży, przydział łóżka) by znikało.
 * Teraz nowa lista osób jest DOPASOWYWANA do dotychczasowej: dopasowane osoby są aktualizowane w miejscu,
 * niedopasowane tworzone, a usunięte kasowane.
 *
 * Kolejność dopasowania:
 *  1. jawne `id` dotychczasowej osoby (panel admina je przysyła),
 *  2. ta sama pozycja i to samo imię + nazwisko,
 *  3. pierwsza nieużyta osoba o tym samym imieniu i nazwisku,
 *  4. ta sama pozycja, o ile liczba osób się nie zmieniła (poprawka literówki w imieniu).
 * (Kroki 2–4 = dotychczasowa reguła przenoszenia deklaracji udziału.)
 *
 * Plik bez importów wykonywalnych (lustro w `api/src/_shared/`).
 */

export interface MatchPrev {
  id: string;
  firstName?: string | null;
  lastName?: string | null;
}

export interface MatchNext {
  id?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}

const nameKey = (p: { firstName?: string | null; lastName?: string | null }) =>
  `${String(p.firstName ?? '').trim()}|${String(p.lastName ?? '').trim()}`.toLowerCase();

/** Dla każdej NOWEJ osoby: indeks dopasowanej DOTYCHCZASOWEJ osoby albo `null` (osoba nowa). */
export function matchParticipants(previous: MatchPrev[], next: MatchNext[]): Array<number | null> {
  const prev = previous ?? [];
  const out: Array<number | null> = next.map(() => null);
  const used = new Set<number>();
  const assign = (i: number, j: number) => {
    out[i] = j;
    used.add(j);
  };
  // 1. jawne id
  next.forEach((p, i) => {
    if (!p.id) return;
    const j = prev.findIndex((q) => q.id === p.id);
    if (j >= 0 && !used.has(j)) assign(i, j);
  });
  // 2. ta sama pozycja i to samo imię + nazwisko
  next.forEach((p, i) => {
    if (out[i] !== null || p.id && prev.some((q) => q.id === p.id)) return;
    if (prev[i] && !used.has(i) && nameKey(prev[i]) === nameKey(p)) assign(i, i);
  });
  // 3. pierwsza nieużyta osoba o tym samym imieniu i nazwisku
  next.forEach((p, i) => {
    if (out[i] !== null || p.id && prev.some((q) => q.id === p.id)) return;
    const j = prev.findIndex((q, k) => !used.has(k) && nameKey(q) === nameKey(p));
    if (j >= 0) assign(i, j);
  });
  // 4. ta sama pozycja przy niezmienionej liczbie osób (tylko dla osób bez jawnego, nieznanego id)
  if (prev.length === next.length) {
    next.forEach((p, i) => {
      if (out[i] !== null || used.has(i)) return;
      if (p.id && !prev.some((q) => q.id === p.id)) return; // obce id = osoba nowa
      assign(i, i);
    });
  }
  return out;
}

/**
 * Pozycja każdej nowej osoby w kolejności, w jakiej baza odda uczestników po zapisie (sortowanie po `createdAt`):
 * najpierw dopasowane osoby w ich dotychczasowej kolejności, potem nowe — w kolejności formularza.
 * Potrzebne, bo pokoje (`roomsJson`) wskazują osoby INDEKSAMI.
 */
export function orderAfterSave(match: Array<number | null>): number[] {
  const kept = match
    .map((j, i) => ({ i, j }))
    .filter((x): x is { i: number; j: number } => x.j !== null)
    .sort((a, b) => a.j - b.j);
  const fresh = match.map((j, i) => ({ i, j })).filter((x) => x.j === null);
  const pos: number[] = match.map(() => 0);
  [...kept, ...fresh].forEach((x, k) => {
    pos[x.i] = k;
  });
  return pos;
}

/** Przelicza indeksy osób w pokojach z kolejności formularza na kolejność po zapisie. */
export function remapRoomIndexes<R extends { participantIndexes: number[] }>(rooms: R[], pos: number[]): R[] {
  return (rooms ?? []).map((r) => ({
    ...r,
    participantIndexes: r.participantIndexes.filter((i) => i >= 0 && i < pos.length).map((i) => pos[i]),
  }));
}
