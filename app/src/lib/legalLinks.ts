import { emptyLegalLinks, normalizeLegalLinks, type LegalLinks } from '@icpe/shared'
import { apiFetch, getAuthToken } from './api'

/**
 * Adresy dokumentów prawnych (polityka prywatności / RODO, regulamin) z panelu ▸ Ustawienia.
 * Formularz pobiera je raz na wizytę; błąd albo brak adresów = zgody zwykłym tekstem (bez linku).
 */

let cached: Promise<LegalLinks> | null = null

export function getLegalLinks(): Promise<LegalLinks> {
  if (!cached) {
    cached = apiFetch<unknown>('/legal-links')
      .then((raw) => normalizeLegalLinks(raw).links)
      .catch(() => {
        cached = null // następna próba przy kolejnym wejściu w krok
        return emptyLegalLinks()
      })
  }
  return cached
}

function auth(): Record<string, string> {
  const t = getAuthToken()
  return t ? { Authorization: `Bearer ${t}` } : {}
}

export async function getAdminLegalLinks(): Promise<LegalLinks> {
  const r = await apiFetch<{ links: unknown }>('/admin/legal-links', { headers: auth() })
  return normalizeLegalLinks(r?.links).links
}

export async function saveAdminLegalLinks(links: LegalLinks): Promise<{ links: LegalLinks; notes: string[] }> {
  const r = await apiFetch<{ links: unknown; notes?: string[] }>('/admin/legal-links', {
    method: 'PUT',
    headers: auth(),
    body: JSON.stringify({ links }),
  })
  cached = null
  return { links: normalizeLegalLinks(r?.links).links, notes: Array.isArray(r?.notes) ? r.notes : [] }
}
