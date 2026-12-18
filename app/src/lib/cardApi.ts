/**
 * Karta Uczestnika — klient API (docs/24-plan-karta-uczestnika.md). Osobny plik, żeby nie rozbudowywać `api.ts`.
 * Dane karty idą wyłącznie w ciałach żądań; numer paszportu wraca z serwera tylko zamaskowany
 * (pełny — wyłącznie `revealPassport`, tylko dla roli ADMIN).
 */
import type { CardConfig, TransportHelp, TravelDirection, TravelMode, TransportNeeds, CardCompleteness, CardAdminFlags, ArrivalRow, PassportField } from '@icpe/shared'
import { apiFetch, getAuthToken } from './api'

const auth = (): Record<string, string> => {
  const tok = getAuthToken()
  return tok ? { Authorization: `Bearer ${tok}` } : {}
}
const enc = encodeURIComponent

export interface CardLeg {
  id?: string
  direction: TravelDirection
  mode: TravelMode
  airport: string | null
  carrier: string | null
  flightNo: string | null
  fromPlace: string | null
  localTime: string
  participantIds: string[]
  transportHelp: TransportHelp
  transportPersons: number | null
  transportNeeds: TransportNeeds | null
  note: string | null
  partnerLink?: string | null
}

export interface CardPassportView {
  masked: string
  issuingCountry: string | null
  expiresOn: string | null
  nameAsInDoc: string | null
  birthDate: string | null
  expiresBeforeEvent: boolean
}

export type DietStatusValue = 'PENDING' | 'ACCEPTED' | 'NEEDS_CONTACT' | null

export interface GuestCardPerson {
  participantId: string
  name: string
  child: boolean
  age: number | null
  citizenship: string | null
  citizenshipSuggested: string | null
  needsPassport: boolean
  passport: CardPassportView | null
  dietary: string | null
  dietStatus: DietStatusValue
  dietReviewNote: string | null
}

export interface GuestCard {
  enabled: true
  config: {
    dueDate: string | null
    travel: { required: 'none' | 'arrival' | 'both'; airports: Array<{ code: string; label: Record<string, string> }>; transportHelp: { partnerUrl: string | null; partnerLabel: Record<string, string> | null } | null } | null
    documents: { required: boolean; fields: PassportField[]; purpose: Record<string, string>; retentionDaysAfterEvent: number } | null
    diets: { review: boolean; editableUntil: string | null }
  }
  today: string
  eventEnd: string | null
  dueState: 'none' | 'open' | 'soon' | 'overdue'
  lock: 'CANCELLED' | 'ENDED' | null
  dietOpen: boolean
  completeness: CardCompleteness
  room: { label: string } | null
  people: GuestCardPerson[]
  legs: CardLeg[]
  notes: Array<{ id: string; body: string; createdAt: string; read: boolean }>
}

export type GuestCardResponse = GuestCard | { enabled: false }

export interface PassportInputDto {
  number: string
  issuingCountry?: string
  expiresOn?: string
  nameAsInDoc?: string
  birthDate?: string
}

// ── gość ─────────────────────────────────────────────────────────────────────────────────────

export function getGuestCard(token: string): Promise<GuestCardResponse> {
  return apiFetch(`/registrations/manage/${enc(token)}/card`)
}

export function saveGuestTravel(token: string, legs: CardLeg[]): Promise<GuestCardResponse> {
  return apiFetch(`/registrations/manage/${enc(token)}/card/travel`, { method: 'PUT', body: JSON.stringify({ legs }) })
}

export function saveGuestPerson(token: string, participantId: string, body: { citizenship?: string | null; dietary?: string }): Promise<GuestCardResponse> {
  return apiFetch(`/registrations/manage/${enc(token)}/card/participants/${enc(participantId)}`, { method: 'PATCH', body: JSON.stringify(body) })
}

export function saveGuestPassport(token: string, participantId: string, body: PassportInputDto): Promise<GuestCardResponse> {
  return apiFetch(`/registrations/manage/${enc(token)}/card/participants/${enc(participantId)}/passport`, { method: 'PUT', body: JSON.stringify(body) })
}

export function markGuestNotesRead(token: string): Promise<{ ok: boolean }> {
  return apiFetch(`/registrations/manage/${enc(token)}/card/notes/read`, { method: 'POST', body: '{}' })
}

// ── panel ────────────────────────────────────────────────────────────────────────────────────

export interface CardConfigAdmin {
  rev: number
  enabled: boolean
  config: CardConfig
  updatedAt: string | null
  updatedBy: string | null
  passportsAvailable: boolean
  problems?: string[]
}

export interface AdminCardPerson extends Omit<GuestCardPerson, 'citizenshipSuggested' | 'passport'> {
  passportRequested: boolean | null
  passport: (CardPassportView & { updatedBy: string; updatedAt: string }) | null
  dietReviewedBy: string | null
  dietReviewedAt: string | null
}

export interface AdminCardNote {
  id: string
  participantId: string | null
  body: string
  visibility: 'INTERNAL' | 'GUEST'
  showAtDesk: boolean
  pinned: boolean
  readByGuestAt: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface AdminCard {
  enabled: boolean
  config: CardConfig
  eventEnd: string | null
  dueState: 'none' | 'open' | 'soon' | 'overdue'
  completeness: CardCompleteness
  flags: CardAdminFlags
  roomLabel: string | null
  roomVisibleToGuest: boolean
  citizenshipSuggested: string | null
  people: AdminCardPerson[]
  legs: Array<CardLeg & { id: string; transportNote: string | null; updatedBy: string; updatedAt: string }>
  notes: AdminCardNote[]
  log: Array<{ id: string; section: string; action: string; actor: string; afterDeadline: boolean; participantId: string | null; detail?: unknown; createdAt: string }>
}

export interface CardOverview {
  enabled: boolean
  config: CardConfig
  dueState: 'none' | 'open' | 'soon' | 'overdue'
  registrations: Array<{
    id: string
    status: string
    locale: string
    registrant: string
    email: string
    completeness: CardCompleteness
    flags: CardAdminFlags
    people: Array<{ id: string; name: string; dietary: string | null; dietStatus: DietStatusValue; citizenship: string | null; needsPassport: boolean; hasPassport: boolean }>
  }>
  arrivals: ArrivalRow[]
}

export function getCardConfig(instanceId: string): Promise<CardConfigAdmin> {
  return apiFetch(`/admin/instances/${enc(instanceId)}/card-config`, { headers: auth() })
}

export function saveCardConfig(instanceId: string, body: { rev: number; enabled: boolean; config: CardConfig }): Promise<CardConfigAdmin> {
  return apiFetch(`/admin/instances/${enc(instanceId)}/card-config`, { method: 'PUT', headers: auth(), body: JSON.stringify(body) })
}

export function getCardOverview(instanceId: string): Promise<CardOverview> {
  return apiFetch(`/admin/instances/${enc(instanceId)}/card-overview`, { headers: auth() })
}

export function acceptDiets(instanceId: string, participantIds: string[]): Promise<{ accepted: number }> {
  return apiFetch(`/admin/instances/${enc(instanceId)}/diets/accept`, { method: 'POST', headers: auth(), body: JSON.stringify({ participantIds }) })
}

export function getAdminCard(registrationId: string): Promise<AdminCard> {
  return apiFetch(`/admin/registrations/${enc(registrationId)}/card`, { headers: auth() })
}

export function saveAdminTravel(registrationId: string, legs: CardLeg[]): Promise<AdminCard> {
  return apiFetch(`/admin/registrations/${enc(registrationId)}/card/travel`, { method: 'PUT', headers: auth(), body: JSON.stringify({ legs }) })
}

export function patchTravelLeg(legId: string, body: { transportHelp?: TransportHelp; transportNote?: string }): Promise<AdminCard> {
  return apiFetch(`/admin/travel-legs/${enc(legId)}`, { method: 'PATCH', headers: auth(), body: JSON.stringify(body) })
}

export function patchAdminPerson(
  participantId: string,
  body: { citizenship?: string | null; passportRequested?: boolean | null; dietary?: string | null; dietStatus?: DietStatusValue; dietReviewNote?: string | null },
): Promise<AdminCard> {
  return apiFetch(`/admin/participants/${enc(participantId)}/card`, { method: 'PATCH', headers: auth(), body: JSON.stringify(body) })
}

export function saveAdminPassport(participantId: string, body: PassportInputDto): Promise<AdminCard> {
  return apiFetch(`/admin/participants/${enc(participantId)}/passport`, { method: 'PUT', headers: auth(), body: JSON.stringify(body) })
}

export function deleteAdminPassport(participantId: string): Promise<AdminCard> {
  return apiFetch(`/admin/participants/${enc(participantId)}/passport`, { method: 'DELETE', headers: auth() })
}

export function revealPassport(participantId: string): Promise<{ number: string }> {
  return apiFetch(`/admin/participants/${enc(participantId)}/passport/reveal`, { method: 'POST', headers: auth(), body: '{}' })
}

export function addCardNote(registrationId: string, body: { body: string; visibility: 'INTERNAL' | 'GUEST'; showAtDesk?: boolean; pinned?: boolean; participantId?: string }): Promise<AdminCard> {
  return apiFetch(`/admin/registrations/${enc(registrationId)}/notes`, { method: 'POST', headers: auth(), body: JSON.stringify(body) })
}

export function patchCardNote(noteId: string, body: Partial<{ body: string; visibility: 'INTERNAL' | 'GUEST'; showAtDesk: boolean; pinned: boolean }>): Promise<AdminCard> {
  return apiFetch(`/admin/notes/${enc(noteId)}`, { method: 'PATCH', headers: auth(), body: JSON.stringify(body) })
}

export function deleteCardNote(noteId: string): Promise<AdminCard> {
  return apiFetch(`/admin/notes/${enc(noteId)}`, { method: 'DELETE', headers: auth() })
}

/** Kod błędu z komunikatu API, np. „… (NOT_REQUIRED).” → NOT_REQUIRED. */
export function cardErrorCodes(e: unknown): string[] {
  const all = [...String((e as Error)?.message ?? '').matchAll(/\(([A-Z_]+(?:, ?[A-Z_]+)*)\)/g)]
  const last = all.length ? all[all.length - 1][1] : ''
  return last ? last.split(',').map((s) => s.trim()).filter(Boolean) : []
}
