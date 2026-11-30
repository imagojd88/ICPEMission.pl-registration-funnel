// Panel ▸ „icpebook admin”: lista mailowa strony książki icpebook.org (API: api/src/book-newsletter).
import { API_URL, apiFetch, getAuthToken, setAuthToken } from './api'

export type BookSubscriberStatus = 'PENDING' | 'CONFIRMED' | 'UNSUBSCRIBED'

export interface BookSubscriber {
  id: string
  email: string
  firstName: string
  /** język strony, z której się zapisano: en | pl | it | es */
  locale: string
  status: BookSubscriberStatus
  consentText: string
  createdAt: string
  lastSentAt: string | null
  confirmedAt: string | null
  unsubscribedAt: string | null
}

export interface BookSubscribersList {
  confirmed: number
  pending: number
  unsubscribed: number
  rows: BookSubscriber[]
}

const auth = (): Record<string, string> => {
  const t = getAuthToken()
  return t ? { Authorization: `Bearer ${t}` } : {}
}

export const getBookSubscribers = () =>
  apiFetch<BookSubscribersList>('/admin/book-newsletter', { headers: auth() })

export const deleteBookSubscriber = (id: string) =>
  apiFetch<{ ok: boolean }>(`/admin/book-newsletter/${encodeURIComponent(id)}`, { method: 'DELETE', headers: auth() })

/** Pobiera CSV potwierdzonych adresów (z autoryzacją) i zapisuje plik w przeglądarce. */
export async function downloadBookSubscribersCsv(): Promise<void> {
  const res = await fetch(`${API_URL}/admin/book-newsletter.csv`, { headers: auth() })
  if (res.status === 401) {
    setAuthToken(null)
    throw new Error('Sesja wygasła — zaloguj się ponownie.')
  }
  if (!res.ok) throw new Error(`Błąd serwera (${res.status})`)
  const blob = await res.blob()
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = `icpebook-lista-mailowa-${new Date().toISOString().slice(0, 10)}.csv`
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
}
