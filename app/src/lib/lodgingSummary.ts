/**
 * Panel ▸ Zgłoszenia ▸ „Noclegi i posiłki”: zestawienie dla ośrodka (czyste funkcje, bez Reacta).
 *
 * Liczy OSOBY z aktywnych zgłoszeń (bez anulowanych i listy rezerwowej — jak licznik miejsc
 * i „Diety i dodatki”), w grupach wiekowych z progów cennika eventu:
 *  - noclegi: per typ zakwaterowania — zarezerwowane pokoje / domki, limit, rezerwa, wolne,
 *    osoby, osobonoce; osobny wiersz „Bez noclegu”; suma kontrolna = wszystkie osoby,
 *  - posiłki: wyżywienie wszystkich uczestników (nocujący + bez noclegu) i — gdy cennik ma
 *    `overnightMealsFee` — posiłki dla nocujących,
 *  - lista imienna: każdy zarezerwowany pokój z osobami, nr pokoju z zakładki „Zakwaterowanie”
 *    i uwagami; osoby bez noclegu.
 *
 * Osoby w pokojach liczone tak samo jak silnik wyceny (`buildPriceInput`): indeks spoza listy
 * albo powtórzony się nie liczy, osoba nieprzypisana do żadnego pokoju = bez noclegu.
 * Pusty pokój nie zajmuje limitu (jak `countRoomsByType`). Ceny nie są tu potrzebne —
 * ośrodek liczy swoje stawki od liczby osób w grupach wiekowych.
 */
import {
  dietAgeGroups, isActiveRegistrationStatus, roomLabel, hasAccommodation,
  type DietAgeGroup, type PricingConfig, type RegistrationDto,
} from '@icpe/shared'

/** Ta sama reguła grupy wiekowej co w zestawieniu diet (`shared/src/diets.ts` › groupOf). */
export function ageGroupOf(p: { type: string; age?: number | null }, childBrackets?: Array<{ ltAge: number }> | null): string {
  const child = String(p.type).toLowerCase() === 'child'
  const lts = [...new Set((childBrackets ?? []).map((b) => Math.floor(Number(b?.ltAge))).filter((n) => Number.isFinite(n) && n > 0))].sort((a, b) => a - b)
  if (lts.length === 0) return child ? 'child' : 'adult'
  if (!child) return 'adult'
  const age = Number(p.age ?? 0) || 0
  for (const lt of lts) if (age < lt) return `lt${lt}`
  return 'adult'
}

/** Polska odmiana liczebnika: 1 noc, 2 noce, 5 nocy. */
export function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one
  const d = n % 10
  const t = n % 100
  return d >= 2 && d <= 4 && (t < 12 || t > 14) ? few : many
}

export interface LodgingTypeRow {
  /** id typu pokoju; '__none' = bez noclegu */
  id: string
  label: string
  /** pokoje / domki tego typu w aktywnych zgłoszeniach */
  rooms: number
  /** w tym w zgłoszeniach z rezerwy dla gości specjalnych */
  roomsReserved: number
  /** limit pokoi w cenniku (0 = bez limitu) */
  stock: number
  /** ile z limitu zablokowano dla gości specjalnych */
  reserved: number
  /** wolne = limit − zajęte (null = bez limitu) */
  left: number | null
  counts: Record<string, number>
  people: number
  /** osoby × noce (0 dla „bez noclegu”) */
  personNights: number
  /** typ usunięty z cennika, a nadal w zgłoszeniach */
  unknown?: boolean
}

export interface LodgingPerson {
  name: string
  groupId: string
  /** wiek dziecka (null = dorosły) */
  age: number | null
}

export interface LodgingListRow {
  registrationId: string
  registrant: string
  /** id typu pokoju; '' = osoby bez noclegu */
  roomTypeId: string
  roomTypeLabel: string
  persons: LodgingPerson[]
  /** numer / nazwa pokoju wpisana w „Zakwaterowanie” (dla całego zgłoszenia) */
  roomLabel: string
  roomNote: string
  /** zgłoszenie z rezerwy dla gości specjalnych */
  reservedPool: boolean
}

export interface MealsRow {
  id: 'all' | 'overnight' | 'dayOnly' | 'overnightExtra'
  label: string
  counts: Record<string, number>
  total: number
}

export interface LodgingSummary {
  groups: DietAgeGroup[]
  nights: number
  /** event ma typy pokoi i co najmniej 1 noc */
  hasAccommodation: boolean
  types: LodgingTypeRow[]
  /** suma kontrolna wszystkich osób w aktywnych zgłoszeniach (nocujący + bez noclegu) */
  totals: Record<string, number>
  people: number
  overnight: number
  withoutRoom: number
  roomsTotal: number
  personNights: number
  registrations: number
  /** zgłoszenia z noclegiem i ile z nich ma wpisany numer pokoju */
  withRoomRegistrations: number
  withRoomLabel: number
  meals: MealsRow[]
  list: LodgingListRow[]
}

type LodgingConfig = Pick<PricingConfig, 'rooms' | 'nights' | 'childBrackets' | 'accommodationOptional' | 'overnightMealsFee'>

export function summarizeLodging(regs: RegistrationDto[], config: LodgingConfig): LodgingSummary {
  const groups = dietAgeGroups(config.childBrackets)
  const zero = () => Object.fromEntries(groups.map((g) => [g.id, 0])) as Record<string, number>
  const withRooms = hasAccommodation(config as PricingConfig)
  const nights = withRooms ? Math.max(0, Number(config.nights) || 0) : 0
  const typeDefs = config.rooms ?? []
  const typeMap = new Map<string, LodgingTypeRow>()
  const typeRow = (id: string): LodgingTypeRow => {
    let row = typeMap.get(id)
    if (!row) {
      const def = typeDefs.find((d) => String(d.id) === id)
      row = {
        id,
        label: id === '__none' ? 'Bez noclegu' : def ? roomLabel(def.name, 'pl') : `${id} (typ usunięty z cennika)`,
        rooms: 0,
        roomsReserved: 0,
        stock: Math.max(0, Number(def?.stock) || 0),
        reserved: Math.max(0, Number(def?.reserved) || 0),
        left: null,
        counts: zero(),
        people: 0,
        personNights: 0,
        ...(def || id === '__none' ? {} : { unknown: true }),
      }
      typeMap.set(id, row)
    }
    return row
  }
  // Wszystkie typy z cennika zawsze w tabeli (także z zerem) — widać, czego nikt nie wybrał i ile zostało.
  if (withRooms) for (const d of typeDefs) typeRow(String(d.id))

  const totals = zero()
  const list: LodgingListRow[] = []
  let people = 0
  let overnight = 0
  let registrations = 0
  let withRoomRegistrations = 0
  let withRoomLabel = 0

  for (const reg of regs ?? []) {
    if (!reg || !isActiveRegistrationStatus(reg.status)) continue
    registrations++
    const registrant = `${reg.contact?.firstName ?? ''} ${reg.contact?.lastName ?? ''}`.trim()
    // Zgłoszenie bez listy osób = 1 dorosły (tak samo liczy licznik miejsc i zestawienie diet).
    const parts: Array<{ type: string; firstName?: string; lastName?: string; age?: number | null }> =
      reg.participants?.length ? reg.participants : [{ type: 'adult', firstName: registrant, lastName: '', age: null }]
    const persons: LodgingPerson[] = parts.map((p) => ({
      name: `${p.firstName ?? ''} ${p.lastName ?? ''}`.trim(),
      groupId: ageGroupOf(p, config.childBrackets),
      age: String(p.type).toLowerCase() === 'child' && p.age != null ? Number(p.age) : null,
    }))
    const label = String(reg.roomLabel ?? '').trim()
    const note = String(reg.roomNote ?? '').trim()
    const reservedPool = !!reg.roomsReserved
    const assigned = new Set<number>()
    let regHasRoom = false

    if (withRooms) {
      for (const rb of reg.rooms ?? []) {
        if (!rb || typeof rb.roomId !== 'string') continue
        const idx: number[] = []
        for (const i of rb.participantIndexes ?? []) {
          if (!Number.isInteger(i) || i < 0 || i >= persons.length || assigned.has(i)) continue
          assigned.add(i)
          idx.push(i)
        }
        if (idx.length === 0) continue
        regHasRoom = true
        const row = typeRow(rb.roomId)
        row.rooms++
        if (reservedPool) row.roomsReserved++
        const inRoom = idx.map((i) => persons[i])
        for (const p of inRoom) {
          row.counts[p.groupId] = (row.counts[p.groupId] ?? 0) + 1
          row.people++
          row.personNights += nights
        }
        list.push({ registrationId: reg.id, registrant, roomTypeId: rb.roomId, roomTypeLabel: row.label, persons: inRoom, roomLabel: label, roomNote: note, reservedPool })
      }
    }
    const without = persons.filter((_, i) => !assigned.has(i))
    if (without.length) {
      const row = typeRow('__none')
      for (const p of without) {
        row.counts[p.groupId] = (row.counts[p.groupId] ?? 0) + 1
        row.people++
      }
      list.push({ registrationId: reg.id, registrant, roomTypeId: '', roomTypeLabel: 'Bez noclegu', persons: without, roomLabel: '', roomNote: '', reservedPool })
    }
    for (const p of persons) totals[p.groupId] = (totals[p.groupId] ?? 0) + 1
    people += persons.length
    overnight += assigned.size
    if (regHasRoom) {
      withRoomRegistrations++
      if (label) withRoomLabel++
    }
  }

  const rank = (t: LodgingTypeRow) => (t.id === '__none' ? 1e6 : t.unknown ? 1e5 : typeDefs.findIndex((d) => String(d.id) === t.id))
  const types = [...typeMap.values()]
    .map((t) => ({ ...t, left: t.id !== '__none' && t.stock > 0 ? t.stock - t.rooms : null }))
    .sort((a, b) => rank(a) - rank(b))
  const noneRow = types.find((t) => t.id === '__none')
  const withoutRoom = noneRow?.people ?? 0
  const overnightCounts = zero()
  for (const t of types) if (t.id !== '__none') for (const g of groups) overnightCounts[g.id] += t.counts[g.id] ?? 0

  const meals: MealsRow[] = [{ id: 'all', label: 'Wyżywienie — wszyscy uczestnicy', counts: { ...totals }, total: people }]
  if (withRooms && (withoutRoom > 0 || config.accommodationOptional)) {
    meals.push({ id: 'overnight', label: 'w tym nocujący', counts: { ...overnightCounts }, total: overnight })
    meals.push({ id: 'dayOnly', label: 'w tym bez noclegu (tylko w ciągu dnia)', counts: { ...zero(), ...(noneRow?.counts ?? {}) }, total: withoutRoom })
  }
  if (withRooms && (Number(config.overnightMealsFee) || 0) > 0) {
    meals.push({ id: 'overnightExtra', label: `Posiłki dla nocujących (np. kolacja i śniadanie) × ${nights} ${plural(nights, 'noc', 'noce', 'nocy')}`, counts: { ...overnightCounts }, total: overnight })
  }

  list.sort((a, b) =>
    (a.roomTypeId === '' ? 1 : 0) - (b.roomTypeId === '' ? 1 : 0)
    || rank(typeMap.get(a.roomTypeId) ?? types[0]) - rank(typeMap.get(b.roomTypeId) ?? types[0])
    || a.registrant.localeCompare(b.registrant, 'pl'))

  return {
    groups,
    nights,
    hasAccommodation: withRooms,
    types,
    totals,
    people,
    overnight,
    withoutRoom,
    roomsTotal: types.reduce((s, t) => s + (t.id === '__none' ? 0 : t.rooms), 0),
    personNights: types.reduce((s, t) => s + t.personNights, 0),
    registrations,
    withRoomRegistrations,
    withRoomLabel,
    meals,
    list,
  }
}

/** Osoby jako tekst: „Anna Kowalska, Jan Kowalski (dziecko, 4 l.)”. */
export function personsText(persons: LodgingPerson[]): string {
  return persons.map((p) => `${p.name || '—'}${p.age !== null ? ` (dziecko, ${p.age} l.)` : ''}`).join(', ')
}

/**
 * Podsumowanie zwykłym tekstem — do e-maila do ośrodka. Bez imion i nazwisk: same liczby
 * (pokoje, osoby w grupach wiekowych, osobonoce, wyżywienie). Lista imienna — w panelu i w CSV.
 */
export function lodgingSummaryText(
  s: LodgingSummary,
  info: { eventTitle: string; dates?: string; place?: string; asOf: string; addons?: Array<{ name: string; ordered: number; limit: number }> },
): string {
  const lines: string[] = []
  const split = (c: Record<string, number>) => s.groups.map((g) => `${g.label}: ${c[g.id] ?? 0}`).join(', ')
  lines.push(`Noclegi i posiłki: ${info.eventTitle}`)
  if (info.dates) lines.push(`Termin: ${info.dates}${info.place ? `, ${info.place}` : ''}`)
  lines.push(`Stan na dzień: ${info.asOf}`)
  lines.push('')
  lines.push(`Liczba osób łącznie: ${s.people} (${split(s.totals)})`)
  if (s.hasAccommodation) {
    lines.push(`Liczba nocy: ${s.nights}`)
    lines.push('')
    lines.push('Noclegi:')
    for (const t of s.types) {
      if (t.id === '__none' || (t.rooms === 0 && t.people === 0)) continue
      lines.push(`- ${t.label}: ${t.rooms} × pokój/domek, ${t.people} os. (${split(t.counts)})`)
    }
    lines.push(`Razem nocujących: ${s.overnight} os.; pokoje/domki: ${s.roomsTotal}; osobonoce: ${s.personNights}`)
    if (s.withoutRoom > 0) {
      const none = s.types.find((t) => t.id === '__none')
      lines.push(`Bez noclegu: ${s.withoutRoom} os. (${split(none?.counts ?? {})})`)
    }
  } else {
    lines.push('Wydarzenie bez noclegów.')
  }
  lines.push('')
  lines.push('Wyżywienie:')
  for (const m of s.meals) lines.push(`- ${m.label}: ${m.total} (${split(m.counts)})`)
  const ordered = (info.addons ?? []).filter((a) => a.ordered > 0)
  if (ordered.length) {
    lines.push('')
    lines.push('Dodatki:')
    for (const a of ordered) lines.push(`- ${a.name}: ${a.ordered}${a.limit ? ` (limit ${a.limit})` : ''}`)
  }
  lines.push('')
  lines.push('Diety: w osobnym zestawieniu.')
  return lines.join('\n')
}
