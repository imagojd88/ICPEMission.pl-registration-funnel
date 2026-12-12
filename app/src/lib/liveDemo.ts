/**
 * „Ekran na żywo” — tryb DEMO (`/live/<slug>?demo=1`) do prób przed wydarzeniem.
 * Dane przykładowe powstają WYŁĄCZNIE w przeglądarce (API nie jest pytane o nic), a ekran pokazuje
 * duży, niewyłączalny napis „DEMO”. Liczniki i lista idą przez tę samą funkcję co prawdziwe dane
 * (`buildLiveStats`), więc poziomy prywatności wyglądają w demo tak samo jak na żywo.
 */
import { buildLiveStats, cleanLivePrivacy, type LivePayload, type LivePrivacy, type LiveRegRow } from '@icpe/shared'

export type DemoScene = 'mid' | 'before' | 'full'

const PEOPLE: Array<[string, string, string]> = [
  ['Anna', 'K', 'PL'], ['Marco', 'R', 'IT'], ['Sarah', 'M', 'GB'], ['Piotr', 'W', 'PL'], ['Ji-woo', 'P', 'KR'],
  ['Maria', 'S', 'MT'], ['Tomasz', 'L', 'PL'], ['Chiara', 'B', 'IT'], ['John', 'D', 'US'], ['Ewa', 'Z', 'PL'],
  ['Lukas', 'H', 'DE'], ['Agnieszka', 'N', 'PL'], ['Paolo', 'F', 'IT'], ['Claire', 'T', 'FR'], ['Michał', 'J', 'PL'],
  ['Grace', 'O', 'PH'], ['Katarzyna', 'G', 'PL'], ['Daniel', 'C', 'IE'], ['Wei', 'L', 'CN'], ['Joanna', 'P', 'PL'],
]
const GROUP_SIZES = [1, 2, 2, 1, 4, 2, 3, 1, 2, 5, 1, 2]
const CAPACITY = 200

export interface DemoState {
  scene: DemoScene
  privacy: LivePrivacy
  slug: string
  rows: LiveRegRow[]
  seq: number
  /** chwila „startu zapisów” w scenie `before` */
  opensAt: number
  nextAt: number
}

function addRow(st: DemoState, at: number, paid: boolean): void {
  const [first, last, country] = PEOPLE[(st.seq * 7 + 3) % PEOPLE.length]
  const taken = st.rows.reduce((s, r) => s + r.people, 0)
  const people = Math.max(1, Math.min(GROUP_SIZES[st.seq % GROUP_SIZES.length], CAPACITY + 6 - taken))
  st.rows.push({
    id: `demo${st.seq}`,
    status: paid ? 'CONFIRMED' : 'AWAITING_TRANSFER',
    createdAt: new Date(at).toISOString(),
    people,
    firstName: first,
    lastName: last,
    countryCode: country,
    paidAt: paid ? new Date(at + 40_000).toISOString() : null,
  })
  st.seq += 1
}

export function demoInit(slug: string, scene: DemoScene, privacy: unknown, now = Date.now()): DemoState {
  const st: DemoState = { scene, privacy: cleanLivePrivacy(privacy), slug, rows: [], seq: 0, opensAt: now - 3600_000, nextAt: now + 3000 }
  if (scene === 'before') {
    st.opensAt = now + 45_000 // 45 s odliczania, potem zgłoszenia zaczynają napływać
    st.nextAt = st.opensAt + 2500
    return st
  }
  const target = scene === 'full' ? 190 : 37
  let t = now - 26 * 60_000
  while (st.rows.reduce((s, r) => s + r.people, 0) < target) {
    addRow(st, t, st.seq % 3 === 0)
    t += Math.round((26 * 60_000) / (scene === 'full' ? 100 : 20))
  }
  return st
}

/** Krok symulacji: co kilka sekund nowe zgłoszenie; czasem wpłata do wcześniejszego. Zatrzymuje się tuż po limicie. */
export function demoTick(st: DemoState, now = Date.now()): void {
  if (now < st.opensAt || now < st.nextAt) return
  const taken = st.rows.reduce((s, r) => s + r.people, 0)
  if (taken < CAPACITY + 4) addRow(st, now, false)
  const unpaid = st.rows.filter((r) => !r.paidAt)
  if (unpaid.length && st.seq % 2 === 0) {
    const r = unpaid[Math.max(0, unpaid.length - 3)]
    r.paidAt = new Date(now).toISOString()
    r.status = 'CONFIRMED'
  }
  st.nextAt = now + 2500 + ((st.seq * 37) % 5) * 900
}

export function demoPayload(st: DemoState, now = Date.now()): LivePayload {
  const stats = buildLiveStats(st.rows, { now, capacity: CAPACITY, privacy: st.privacy })
  const cabinsLeft = Math.max(0, 4 - Math.floor(stats.taken / 45))
  return {
    slug: st.slug,
    title: { pl: 'Wydarzenie przykładowe', en: 'Sample event' },
    startsAt: new Date(now + 150 * 86400_000).toISOString(),
    endsAt: new Date(now + 154 * 86400_000).toISOString(),
    location: '',
    phase: now < st.opensAt ? 'before' : 'open',
    opensAt: new Date(st.opensAt).toISOString(),
    registerUrl: `${window.location.origin}/r/${encodeURIComponent(st.slug)}`,
    privacy: st.privacy,
    stats,
    rooms: [
      { id: 'cabin', name: { pl: 'Domek na wyłączność', en: 'Private cabin' }, left: cabinsLeft, total: 4, soldOut: cabinsLeft <= 0 },
      { id: 'single', name: { pl: 'Pokój jednoosobowy', en: 'Single room' }, left: Math.max(0, 6 - Math.floor(stats.taken / 20)), total: 6, soldOut: stats.taken >= 120 },
    ],
    pollMs: 1000,
    serverTime: new Date(now).toISOString(),
  }
}
