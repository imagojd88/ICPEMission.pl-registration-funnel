import type { TrExport, TrLang, TrProposalStatus } from '@icpe/shared'
import { API_URL, apiFetch, getAuthToken } from './api'

/**
 * „Zgłoś poprawki tłumaczenia” — wywołania API: strona tłumacza (/tlumaczenia/<klucz>, bez logowania)
 * i sekcja panelu (Ustawienia ▸ „Tłumaczenia — poprawki od tłumaczy”). Osobny plik, żeby nie rozrastał się api.ts.
 */

// ── strona tłumacza ─────────────────────────────────────────────────────────

export interface TranslatorItem {
  id: string
  kind: 'locale' | 'mail' | 'shared'
  group: string
  label: string
  en: string | null
  pl: string | null
  cur: string | null
  staff?: boolean
  readonly?: string
  occ?: number
  attention?: string
}
export interface TranslatorRow {
  proposal: string
  comment: string
  reviewed: boolean
  base: string
  status: TrProposalStatus
  /** null = bieżący szkic; liczba = numer tury, w której zgłoszono */
  round: number | null
  rejectReason?: string
}
export interface TranslatorView {
  invite: { lang: TrLang; name: string; locked: boolean; lockedAt: string | null }
  catalog: { hash: string }
  limits: { text: number; comment: number; note: number }
  groups: Record<string, { pl: string; en: string; order: number }>
  items: TranslatorItem[]
  rows: Record<string, TranslatorRow>
  generalNote: string
  rounds: Array<{ no: number; status: 'WAITING' | 'DEPLOYED'; fixes: number; comments: number; generalNote: string; submittedAt: string; deployedAt: string | null }>
}

export type TrResult<T> =
  | { kind: 'ok'; data: T }
  | { kind: 'gone' }
  | { kind: 'refused'; status: number; code: string; message: string; body: Record<string, unknown> }
  | { kind: 'error' }

/** Zapytanie strony tłumacza: rozróżnia dane · 404 (zły / wyłączony klucz) · odmowę z kodem · błąd przejściowy (sieć, uśpione API). */
async function trFetch<T>(key: string, path: string, init?: RequestInit, timeoutMs = 20000): Promise<TrResult<T>> {
  if (!API_URL) return { kind: 'error' }
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const res = await fetch(`${API_URL}/translations/t/${encodeURIComponent(key)}${path}`, {
      ...init,
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', ...init?.headers },
    })
    if (res.status === 404) return { kind: 'gone' }
    if (res.status === 400 || res.status === 409) {
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
      return { kind: 'refused', status: res.status, code: typeof body.code === 'string' ? body.code : '', message: typeof body.message === 'string' ? body.message : '', body }
    }
    if (!res.ok) return { kind: 'error' }
    return { kind: 'ok', data: (await res.json()) as T }
  } catch {
    return { kind: 'error' }
  } finally {
    clearTimeout(timer)
  }
}

export const fetchTranslatorView = (key: string) => trFetch<TranslatorView>(key, '')
export const fetchTranslatorOthers = (key: string) => trFetch<{ langs: string[]; values: Record<string, Record<string, string>> }>(key, '/others')
export const saveTranslatorItem = (key: string, body: { phraseId: string; proposal?: string; comment?: string; reviewed?: boolean; base?: string; clear?: boolean }) =>
  trFetch<{ ok: true; row: TranslatorRow | null }>(key, '/items', { method: 'PUT', body: JSON.stringify(body) })
export const saveTranslatorNote = (key: string, text: string) => trFetch<{ ok: true; generalNote: string }>(key, '/note', { method: 'PUT', body: JSON.stringify({ text }) })
export const submitTranslatorRound = (key: string) =>
  trFetch<{ ok: true; round: { no: number; fixes: number; comments: number; generalNote: boolean }; staleLeft: number }>(key, '/submit', { method: 'POST', body: '{}' }, 40000)
export const reopenTranslator = (key: string) => trFetch<{ ok: true }>(key, '/reopen', { method: 'POST', body: '{}' })

// ── panel ───────────────────────────────────────────────────────────────────

const auth = (): Record<string, string> => {
  const tok = getAuthToken()
  return tok ? { Authorization: `Bearer ${tok}` } : {}
}

export interface TrInviteAdmin {
  id: string
  key: string
  path: string
  lang: TrLang
  name: string
  email: string | null
  enabled: boolean
  locked: boolean
  lastActiveAt: string | null
  createdAt: string
  attention: Array<{ id: string; note: string }>
  progress: { total: number; reviewed: number; fixes: number; comments: number }
  drafts: number
  rounds: number
}
export interface TrRoundAdmin {
  id: string
  no: number
  lang: TrLang
  status: 'WAITING' | 'DEPLOYED'
  fixes: number
  comments: number
  hasNote: boolean
  author: string
  submittedAt: string
  deployedAt: string | null
  readKeyExpiresAt: string | null
  exportPath: string | null
}
export interface TrOverview {
  waiting: number
  invites: TrInviteAdmin[]
  rounds: TrRoundAdmin[]
  pendingLocale: Array<{ id: string; lang: string }>
  catalog: { hash: string; source: string; total: number; locale: number; mail: number; shared: number; unparsed: number }
  appUrl: string
}
export interface TrRoundRowAdmin {
  id: string
  phraseId: string
  lang: string
  base: string
  proposal: string
  comment: string
  status: TrProposalStatus
  rejectReason: string | null
  current: string | null
  en: string | null
  pl: string | null
  context: string
  missing: boolean
  conflict: boolean
  others: Array<{ author: string; proposal: string; status: string }>
}
export interface TrRoundDetail {
  round: TrRoundAdmin & { generalNote: string }
  rows: TrRoundRowAdmin[]
  export: TrExport | null
  command: string
  exportFileName: string
}

export const getTranslationsOverview = () => apiFetch<TrOverview>('/admin/translations', { headers: auth() })
export const getTranslationsBadge = () => apiFetch<{ waiting: number }>('/admin/translations/badge', { headers: auth() })
export const syncTranslations = (values: Array<{ id: string; lang: string; value: string }>) =>
  apiFetch<{ deployed: number; stale: number; rounds: number }>('/admin/translations/sync', { method: 'POST', headers: auth(), body: JSON.stringify({ values }) })
export const createTranslatorInvite = (body: { lang: string; name: string; email?: string }) =>
  apiFetch<TrInviteAdmin>('/admin/translations/invites', { method: 'POST', headers: auth(), body: JSON.stringify(body) })
export const updateTranslatorInvite = (id: string, body: { enabled?: boolean; name?: string; email?: string; attention?: Array<{ id: string; note: string }> }) =>
  apiFetch<{ ok: true }>(`/admin/translations/invites/${id}`, { method: 'PATCH', headers: auth(), body: JSON.stringify(body) })
export const rotateTranslatorKey = (id: string) =>
  apiFetch<{ ok: true; key: string; path: string }>(`/admin/translations/invites/${id}/rotate-key`, { method: 'POST', headers: auth(), body: '{}' })
export const getTranslationRound = (id: string) => apiFetch<TrRoundDetail>(`/admin/translations/rounds/${id}`, { headers: auth() })
export const ensureTranslationReadKey = (id: string) =>
  apiFetch<{ exportPath: string | null; command: string }>(`/admin/translations/rounds/${id}/read-key`, { method: 'POST', headers: auth(), body: '{}' })
export const markTranslationRoundDeployed = (id: string) =>
  apiFetch<{ ok: true }>(`/admin/translations/rounds/${id}/mark-deployed`, { method: 'POST', headers: auth(), body: '{}' })
export const rejectTranslationProposal = (id: string, body: { reason?: string; undo?: boolean }) =>
  apiFetch<{ ok: true }>(`/admin/translations/proposals/${id}/reject`, { method: 'POST', headers: auth(), body: JSON.stringify(body) })

/** Adres eksportu tury dla asystenta (pełny, z kluczem odczytu). */
export const translationExportUrl = (exportPath: string): string => `${API_URL}${exportPath}`
