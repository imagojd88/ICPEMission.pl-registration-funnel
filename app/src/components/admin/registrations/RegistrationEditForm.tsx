import { useState, useMemo, useEffect, useRef } from 'react'
import { X, Plus, Trash2 } from 'lucide-react'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import { pricingFor, availableCurrencies, baseCurrency, normalizeCurrency, type CurrencyCode, computePrice, formatMoney, roomLabel, cleanDonation, pricingAt, warsawDate, eventAddons, addonLabel, addonLimit, addonPrice, displayDietary } from '@icpe/shared'
import { usePanelStale, STALE_SAVE_MESSAGE } from '@/lib/panelVersion'
import { funnelPriceInput, isAccommodationOptional } from '../../../lib/funnelPrice'
import type { PricingConfig, DeclarationDef } from '@icpe/shared'
import { isDeclared, pickDeclarationText } from '@icpe/shared'
import type { RegistrationDto } from '@icpe/shared'
import { adminUpdateRegistration } from '@/lib/api'
import { countryOptions } from '@/lib/countries'

interface EditParticipant {
  id: string
  /** id osoby w bazie (brak = dodana w tym formularzu) — serwer aktualizuje ją w miejscu, nie tworzy od nowa */
  dbId?: string
  firstName: string
  lastName: string
  type: 'adult' | 'child'
  age: string
  gender: string // 'M' | 'F' | ''
  dietary: string
  /** deklaracje udziału: id → tak / nie (stan w formularzu) */
  decl: Record<string, boolean>
}
interface EditRoom {
  uid: string
  roomId: string
  pids: string[]
}

let uid = 0
const nextUid = () => `x-${++uid}-${Date.now()}`

export default function RegistrationEditForm({
  registration,
  pricingConfig: eventPricing,
  declarationDefs = [],
  focusSection,
  onClose,
  onSaved,
}: {
  registration: RegistrationDto
  pricingConfig: PricingConfig
  /** „deklaracje udziału” eventu (np. ewangelizacja po rekolekcjach); pusta = sekcji nie ma, a deklaracje zostają bez zmian */
  declarationDefs?: DeclarationDef[]
  /** Otwórz formularz przewinięty do sekcji (przycisk „Zmień pokoje” w szczegółach zgłoszenia). */
  focusSection?: 'rooms'
  onClose: () => void
  onSaved: () => void
}) {
  // Waluta zgłoszenia (zapisana przy rejestracji). Admin może ją zmienić — cena liczy się wtedy od nowa
  // z cennika nowej waluty; API odmawia, gdy są już zaksięgowane wpłaty w starej walucie.
  const origCurrency: CurrencyCode = normalizeCurrency(registration.currency) ?? baseCurrency(eventPricing)
  const [regCurrency, setRegCurrency] = useState<CurrencyCode>(origCurrency)
  const currencyChoices = useMemo(() => {
    const list = availableCurrencies(eventPricing)
    return list.includes(origCurrency) ? list : [origCurrency, ...list]
  }, [eventPricing, origCurrency])
  // Cennik w walucie zgłoszenia, z poziomem cen z dnia zapisu — tak samo liczy API (cena z dnia rejestracji nie rośnie).
  const pricingConfig = useMemo(
    () => pricingAt(pricingFor(eventPricing, regCurrency), warsawDate(registration.createdAt)),
    [eventPricing, regCurrency, registration.createdAt],
  )

  const roomTypes = pricingConfig.rooms ?? []
  const money = (n: number) => formatMoney(n, pricingConfig.currency, 'pl')

  const [contact, setContact] = useState({
    firstName: registration.contact.firstName ?? '',
    lastName: registration.contact.lastName ?? '',
    email: registration.contact.email ?? '',
    phone: registration.contact.phone ?? '',
    // Kraj zamieszkania (ISO alpha-2); '' = nie podano → o płatności online decyduje język zgłoszenia.
    countryCode: registration.contact.countryCode ?? '',
  })
  const countries = useMemo(() => countryOptions('pl'), [])
  const [participants, setParticipants] = useState<EditParticipant[]>(
    registration.participants.map((p, i) => ({
      id: `p${i}`,
      dbId: p.id,
      firstName: p.firstName ?? '',
      lastName: p.lastName ?? '',
      type: p.type === 'child' ? 'child' : 'adult',
      age: p.age != null ? String(p.age) : '',
      gender: p.gender === 'F' ? 'F' : p.gender === 'M' ? 'M' : '',
      // Dawna etykieta diety („Bez laktozy”) pokazywana i zapisywana pod aktualną nazwą („Bez mleka”).
      dietary: displayDietary(p.dietary),
      decl: Object.fromEntries(declarationDefs.map((d) => [d.id, isDeclared(p.declarations, d.id)])),
    })),
  )
  const [rooms, setRooms] = useState<EditRoom[]>(
    (registration.rooms ?? []).map((r) => ({
      uid: nextUid(),
      roomId: r.roomId,
      pids: r.participantIndexes.map((idx) => `p${idx}`),
    })),
  )
  const [options, setOptions] = useState({
    transport: !!registration.options?.transport,
    bedding: !!registration.options?.bedding,
  })
  // Darowizna gościa (dofinansowanie pobytu innych) — admin może ją poprawić albo usunąć (puste = 0).
  const [donationText, setDonationText] = useState(registration.options?.donation ? String(registration.options.donation) : '')
  const donation = cleanDonation(donationText)
  const showDonation = !!pricingConfig.donationEnabled || (registration.options?.donation ?? 0) > 0
  // Dodatki z limitem (np. dostawka): definicje eventu + sztuki zamówione w tym zgłoszeniu.
  const addonDefs = useMemo(() => eventAddons(eventPricing), [eventPricing])
  const [addons, setAddons] = useState<Record<string, number>>({ ...(registration.options?.addons ?? {}) })
  const addonsChanged = JSON.stringify(Object.entries(addons).filter(([, q]) => q > 0).sort()) !== JSON.stringify(Object.entries(registration.options?.addons ?? {}).filter(([, q]) => Number(q) > 0).sort())
  const setAddonQty = (id: string, raw: string) => {
    const q = Math.max(0, Math.min(99, parseInt(raw.replace(/\D/g, '')) || 0))
    setAddons((prev) => {
      const next = { ...prev }
      if (q > 0) next[id] = q
      else delete next[id]
      return next
    })
  }
  // Limit dodatku wyczerpany → pytanie, czy przekroczyć (API zwraca 409 z kodem ADDON_SOLD_OUT).
  const [overLimitAsk, setOverLimitAsk] = useState<string | null>(null)
  // Twardy limit miejsc: zwiększenie liczby osób ponad limit → pytanie, czy przekroczyć (API zwraca 409 EVENT_FULL z `overBy`).
  const [overCapAsk, setOverCapAsk] = useState<{ message: string; overBy?: number; addons: boolean } | null>(null)
  const stalePanel = usePanelStale()
  const [dietaryNotes, setDietaryNotes] = useState(registration.dietaryNotes ?? '')
  // Pokoje z puli zarezerwowanej dla gości specjalnych (nie zmniejszają puli zapisów publicznych).
  const [roomsReserved, setRoomsReserved] = useState(!!registration.roomsReserved)
  const hasReserve = (pricingConfig.rooms ?? []).some((r) => (r.reserved ?? 0) > 0)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const roomsRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (focusSection === 'rooms') roomsRef.current?.scrollIntoView({ block: 'start' })
  }, [focusSection])

  // Ręczna korekta ceny (np. zgłoszenie sprzed zmian w cenniku, rabat rodzinny, kwota ustalona z gościem).
  const adj0 = registration.options?.adjustment
  const [adjPct, setAdjPct] = useState(adj0?.discountPct ? String(adj0.discountPct) : '')
  const [adjAmount, setAdjAmount] = useState(adj0?.discountAmount ? String(adj0.discountAmount) : '')
  const [adjOverride, setAdjOverride] = useState(typeof adj0?.overrideTotal === 'number' ? String(adj0.overrideTotal) : '')
  const [adjNote, setAdjNote] = useState(adj0?.note ?? '')
  const num = (v: string) => {
    const n = parseFloat(v.replace(',', '.'))
    return Number.isFinite(n) && n >= 0 ? n : undefined
  }
  const adjustment = (() => {
    const a: { discountPct?: number; discountAmount?: number; overrideTotal?: number; note?: string } = {}
    const pct = num(adjPct)
    if (pct) a.discountPct = Math.min(100, pct)
    const amt = num(adjAmount)
    if (amt) a.discountAmount = amt
    if (adjOverride.trim() !== '' && num(adjOverride) !== undefined) a.overrideTotal = num(adjOverride)
    if (adjNote.trim()) a.note = adjNote.trim()
    return Object.keys(a).length ? a : undefined
  })()

  const showTransport = (pricingConfig.options?.transport ?? 0) > 0
  const showBedding = (pricingConfig.options?.bedding ?? 0) > 0

  // Żywa cena (pełny wynik — rozbicie na osoby + korekta)
  const priced = useMemo(() => {
    // Osoby bez pokoju (nocleg opcjonalny) liczone jako „bez noclegu" — tak samo jak w API.
    const { input, owners } = funnelPriceInput(
      participants.map((p) => ({ type: p.type, age: parseInt(p.age) || 0 })),
      rooms.map((r) => ({
        roomId: r.roomId,
        participantIndexes: r.pids.map((pid) => participants.findIndex((p) => p.id === pid)).filter((i) => i >= 0),
      })),
      pricingConfig,
      { transport: options.transport, bedding: options.bedding, donation, addons, ...(adjustment ? { adjustment } : {}) },
      registration.discountCode,
    )
    try {
      return { result: computePrice(input, pricingConfig), owners }
    } catch {
      return null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rooms, participants, options, donation, addons, pricingConfig, registration.discountCode, JSON.stringify(adjustment)])
  const total = priced?.result.total ?? 0
  const lineFor = (pIdx: number) => {
    if (!priced) return undefined
    const li = priced.owners.indexOf(pIdx)
    return li >= 0 ? priced.result.lines[li] : undefined
  }

  // ── Uczestnicy ──────────────────────────────────────────────
  const addParticipant = () =>
    setParticipants((p) => [...p, { id: nextUid(), firstName: '', lastName: '', type: 'adult', age: '', gender: '', dietary: '', decl: {} }])
  const updateParticipant = (id: string, patch: Partial<EditParticipant>) =>
    setParticipants((p) => p.map((x) => (x.id === id ? { ...x, ...patch } : x)))
  const removeParticipant = (id: string) => {
    setParticipants((p) => p.filter((x) => x.id !== id))
    setRooms((rs) => rs.map((r) => ({ ...r, pids: r.pids.filter((pid) => pid !== id) })))
  }

  // ── Pokoje ──────────────────────────────────────────────────
  const addRoom = () => setRooms((rs) => [...rs, { uid: nextUid(), roomId: roomTypes[0]?.id ?? '', pids: [] }])
  const removeRoom = (u: string) => setRooms((rs) => rs.filter((r) => r.uid !== u))
  const setRoomType = (u: string, roomId: string) => setRooms((rs) => rs.map((r) => (r.uid === u ? { ...r, roomId } : r)))
  const toggleAssign = (u: string, pid: string, checked: boolean) =>
    setRooms((rs) =>
      rs.map((r) => {
        if (r.uid !== u) return r
        return { ...r, pids: checked ? [...r.pids, pid] : r.pids.filter((x) => x !== pid) }
      }),
    )

  const assignedPids = new Set(rooms.flatMap((r) => r.pids))

  function validate(): string | null {
    if (!contact.firstName.trim() || !contact.email.trim()) return 'Podaj imię i e-mail zgłaszającego.'
    if (participants.length === 0) return 'Dodaj przynajmniej jednego uczestnika.'
    if (participants.some((p) => !p.firstName.trim())) return 'Uzupełnij imię każdego uczestnika.'
    // Nocleg opcjonalny: osoby bez pokoju = bez noclegu (dozwolone).
    if (roomTypes.length > 0 && !isAccommodationOptional(pricingConfig)) {
      const unassigned = participants.filter((p) => !assignedPids.has(p.id))
      if (rooms.length === 0) return 'Dodaj pokój i przypisz do niego uczestników.'
      if (unassigned.length > 0) return `Przypisz wszystkich uczestników do pokoi — brakuje ${unassigned.length}.`
    }
    return null
  }

  async function handleSave(overLimit = false, overCapacity = false) {
    if (stalePanel) { setError(STALE_SAVE_MESSAGE); return }
    const err = validate()
    if (err) {
      setError(err)
      return
    }
    setSaving(true)
    setError(null)
    setOverLimitAsk(null)
    setOverCapAsk(null)
    try {
      await adminUpdateRegistration(registration.id, {
        contact: {
          firstName: contact.firstName.trim(),
          lastName: contact.lastName.trim(),
          email: contact.email.trim(),
          phone: contact.phone.trim() || undefined,
          // '' czyści zapisany kraj (API usuwa wtedy pole).
          countryCode: contact.countryCode,
        },
        participants: participants.map((p) => ({
          ...(p.dbId ? { id: p.dbId } : {}),
          type: p.type,
          firstName: p.firstName.trim(),
          lastName: p.lastName.trim() || undefined,
          age: p.age ? parseInt(p.age) : undefined,
          gender: p.gender || undefined,
          dietary: p.dietary.trim() || undefined,
          // Deklaracje udziału: wysyłane tylko, gdy event je ma. Serwer zmienia wpis (ze śladem „zmienił admin”) wyłącznie tam,
          // gdzie stan faktycznie się różni; pozostałe wpisy zachowują czas i źródło.
          ...(declarationDefs.length ? { declarations: Object.fromEntries(declarationDefs.map((d) => [d.id, p.decl[d.id] === true])) } : {}),
        })),
        rooms: rooms
          .map((r) => ({
            roomId: r.roomId,
            participantIndexes: r.pids.map((pid) => participants.findIndex((p) => p.id === pid)).filter((i) => i >= 0),
          }))
          .filter((r) => r.participantIndexes.length > 0),
        // `addons` wysyłamy tylko po zmianie — bez pola API zostawia zamówione dodatki bez ruszania.
        options: { ...options, donation, ...(adjustment ? { adjustment } : {}), ...(addonsChanged ? { addons, ...(overLimit ? { addonsOverLimit: true } : {}) } : {}) },
        discountCode: registration.discountCode,
        dietaryNotes: dietaryNotes.trim() || null,
        roomsReserved,
        // Świadome przekroczenie twardego limitu miejsc (po potwierdzeniu w oknie niżej).
        ...(overCapacity ? { overCapacity: true } : {}),
        // Waluta idzie do API tylko przy świadomej zmianie (potwierdzonej w oknie przy wyborze).
        ...(regCurrency !== origCurrency ? { currency: regCurrency, confirmCurrencyChange: true } : {}),
      })
      onSaved()
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e)
      if ((e as { code?: string } | null)?.code === 'ADDON_SOLD_OUT' && !overLimit) setOverLimitAsk(message)
      else if ((e as { code?: string } | null)?.code === 'EVENT_FULL' && !overCapacity) setOverCapAsk({ message, overBy: (e as { overBy?: number }).overBy, addons: overLimit })
      else setError(message)
    } finally {
      setSaving(false)
    }
  }

  const inputCls = 'rounded-[10px] border px-3 py-2 text-sm'
  const inputStyle = { borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)' } as const

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.45)' }} onClick={onClose}>
      <div
        className="w-full rounded-[18px] overflow-hidden flex flex-col"
        style={{ maxWidth: 680, maxHeight: '92vh', background: 'var(--surface)', border: '1px solid var(--border)' }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4" style={{ borderBottom: '1px solid var(--border)' }}>
          <p className="font-bold text-base" style={{ color: 'var(--ink)' }}>Edycja zgłoszenia</p>
          <button onClick={onClose} className="p-1.5 rounded-[8px]" style={{ color: 'var(--faint)', background: 'none', border: 'none', cursor: 'pointer' }}>
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5 flex flex-col gap-6">
          {/* Kontakt */}
          <section className="flex flex-col gap-3">
            <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Zgłaszający</p>
            <div className="grid grid-cols-2 gap-3">
              <Input label="Imię" value={contact.firstName} onChange={(e) => setContact({ ...contact, firstName: e.target.value })} />
              <Input label="Nazwisko" value={contact.lastName} onChange={(e) => setContact({ ...contact, lastName: e.target.value })} />
              <Input label="E-mail" value={contact.email} onChange={(e) => setContact({ ...contact, email: e.target.value })} />
              <Input label="Telefon" value={contact.phone} onChange={(e) => setContact({ ...contact, phone: e.target.value })} />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="reg-edit-country" className="text-sm font-medium" style={{ color: 'var(--ink)' }}>Kraj zamieszkania</label>
              <select
                id="reg-edit-country"
                value={contact.countryCode}
                onChange={(e) => setContact({ ...contact, countryCode: e.target.value })}
                className="w-full rounded-[12px] border px-3 py-[11px] text-sm"
                style={{ borderColor: 'var(--border)', background: 'var(--surface-2)', color: 'var(--ink)' }}
              >
                <option value="">— nie podano —</option>
                {/* Wartość spoza listy (stare dane) zostaje widoczna, żeby zapis jej nie zgubił po cichu. */}
                {contact.countryCode && ![...countries.common, ...countries.rest].some((c) => c.code === contact.countryCode) && (
                  <option value={contact.countryCode}>{contact.countryCode}</option>
                )}
                {countries.common.map((c) => (
                  <option key={c.code} value={c.code}>{c.name}</option>
                ))}
                <option disabled>──────────</option>
                {countries.rest.map((c) => (
                  <option key={c.code} value={c.code}>{c.name}</option>
                ))}
              </select>
              <p className="text-xs" style={{ color: 'var(--faint)' }}>
                Płatność online (Tpay) jest tylko dla mieszkańców Polski. „Nie podano” = decyduje język zgłoszenia (polski → Tpay).
              </p>
            </div>
          </section>

          {/* Uczestnicy */}
          <section className="flex flex-col gap-3">
            <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Uczestnicy</p>
            {participants.map((p) => (
              <div key={p.id} className="flex flex-wrap items-end gap-2 p-3 rounded-[12px]" style={{ background: 'var(--surface-2)' }}>
                <input value={p.firstName} onChange={(e) => updateParticipant(p.id, { firstName: e.target.value })} placeholder="Imię" className={inputCls} style={{ ...inputStyle, flex: 1, minWidth: 90 }} />
                <input value={p.lastName} onChange={(e) => updateParticipant(p.id, { lastName: e.target.value })} placeholder="Nazwisko" className={inputCls} style={{ ...inputStyle, flex: 1, minWidth: 90 }} />
                <select value={p.type} onChange={(e) => updateParticipant(p.id, { type: e.target.value as 'adult' | 'child' })} className={inputCls} style={{ ...inputStyle, width: 96 }}>
                  <option value="adult">Dorosły</option>
                  <option value="child">Dziecko</option>
                </select>
                <input value={p.age} onChange={(e) => updateParticipant(p.id, { age: e.target.value })} placeholder="wiek" inputMode="numeric" className={inputCls} style={{ ...inputStyle, width: 64 }} />
                <select value={p.gender} onChange={(e) => updateParticipant(p.id, { gender: e.target.value })} className={inputCls} style={{ ...inputStyle, width: 70 }}>
                  <option value="">—</option>
                  <option value="F">K</option>
                  <option value="M">M</option>
                </select>
                <button onClick={() => removeParticipant(p.id)} className="p-2 rounded-[8px]" style={{ color: 'var(--err)', background: 'none', border: 'none', cursor: 'pointer' }}><Trash2 size={15} /></button>
                {declarationDefs.map((d) => (
                  <label key={d.id} className="flex items-start gap-2 text-sm cursor-pointer" style={{ flexBasis: '100%', color: 'var(--ink)' }}>
                    <input
                      type="checkbox"
                      className="accent-[var(--brand)] w-4 h-4 mt-0.5"
                      data-declaration={d.id}
                      checked={p.decl[d.id] === true}
                      onChange={(e) => updateParticipant(p.id, { decl: { ...p.decl, [d.id]: e.target.checked } })}
                    />
                    <span>{pickDeclarationText(d.label, 'pl') || d.id}{!d.enabled ? ' (deklaracja wyłączona)' : ''}</span>
                  </label>
                ))}
              </div>
            ))}
            <Button size="sm" variant="outline" onClick={addParticipant}><Plus size={14} /> Dodaj uczestnika</Button>
            {declarationDefs.length > 0 && (
              <p className="text-xs" style={{ color: 'var(--faint)' }}>
                Deklaracja udziału w wydarzeniu towarzyszącym jest niezobowiązująca i nie zmienia ceny. Zmiana zapisana tutaj dostaje znacznik „zmienił admin”; gość nadal może ją zmienić na swojej stronie zgłoszenia (do terminu ustawionego w evencie).
              </p>
            )}
          </section>

          {/* Pokoje */}
          {roomTypes.length > 0 && (
            <section ref={roomsRef} className="flex flex-col gap-3" style={{ scrollMarginTop: 12 }}>
              <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>
                Pokoje{isAccommodationOptional(pricingConfig) ? ' (nocleg opcjonalny)' : ''}
              </p>
              {(hasReserve || roomsReserved) && (
                <label className="flex items-start gap-2 text-sm rounded-[10px] px-3 py-2 cursor-pointer" style={{ background: roomsReserved ? 'var(--brand-soft)' : 'var(--surface-2)', border: `1px solid ${roomsReserved ? 'var(--brand)' : 'var(--border)'}`, color: 'var(--ink)' }}>
                  <input type="checkbox" checked={roomsReserved} onChange={(e) => setRoomsReserved(e.target.checked)} className="accent-[var(--brand)] w-4 h-4 mt-0.5" />
                  <span className="flex flex-col">
                    Pokoje z rezerwy dla gości specjalnych
                    <span className="text-xs" style={{ color: 'var(--muted)' }}>
                      Pokoje tego zgłoszenia liczą się do puli zablokowanej dla gości specjalnych, nie do miejsc w zapisach publicznych. Limit nie blokuje zapisu przez admina.
                    </span>
                  </span>
                </label>
              )}
              {isAccommodationOptional(pricingConfig) && (
                <p className="text-xs -mt-1" style={{ color: 'var(--muted)' }}>
                  {(() => {
                    const without = participants.filter((p) => !assignedPids.has(p.id))
                    return without.length === 0
                      ? 'Wszyscy z noclegiem.'
                      : `Bez noclegu: ${without.map((p) => p.firstName.trim() || '—').join(', ')} (płacą formację + wyżywienie).`
                  })()}
                </p>
              )}
              {rooms.map((r, ri) => (
                <div key={r.uid} className="flex flex-col gap-2 p-3 rounded-[12px]" style={{ border: '1px solid var(--border)', background: 'var(--surface)' }}>
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>Pokój {ri + 1}</span>
                    <select value={r.roomId} onChange={(e) => setRoomType(r.uid, e.target.value)} className={inputCls} style={{ ...inputStyle, flex: 1 }}>
                      {roomTypes.map((rt) => (
                        <option key={rt.id} value={rt.id}>{roomLabel(rt.name, 'pl')} — {money(rt.perPerson)}{rt.priceUnit === 'room' ? ' za pokój' : '/os'}{pricingConfig.roomPricePer === 'stay' ? ' za pobyt' : ''} · maks. {rt.cap}</option>
                      ))}
                    </select>
                    <button onClick={() => removeRoom(r.uid)} className="p-2 rounded-[8px]" style={{ color: 'var(--err)', background: 'none', border: 'none', cursor: 'pointer' }}><Trash2 size={15} /></button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {participants.map((p) => {
                      const checked = r.pids.includes(p.id)
                      const inOther = !checked && assignedPids.has(p.id)
                      return (
                        <button
                          key={p.id}
                          onClick={() => !inOther && toggleAssign(r.uid, p.id, !checked)}
                          disabled={inOther}
                          className="text-xs px-2.5 py-1 rounded-full"
                          style={{
                            border: `1px solid ${checked ? 'var(--brand)' : 'var(--border)'}`,
                            background: checked ? 'var(--brand)' : 'transparent',
                            color: checked ? '#fff' : inOther ? 'var(--faint)' : 'var(--ink)',
                            opacity: inOther ? 0.5 : 1,
                            cursor: inOther ? 'not-allowed' : 'pointer',
                          }}
                        >
                          {p.firstName || 'Uczestnik'}
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))}
              <Button size="sm" variant="outline" onClick={addRoom}><Plus size={14} /> Dodaj pokój</Button>
            </section>
          )}

          {/* Darowizna */}
          {showDonation && (
            <section className="flex flex-col gap-2">
              <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Darowizna na dofinansowanie pobytu innych</p>
              <div className="flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>
                <input value={donationText} onChange={(e) => setDonationText(e.target.value.replace(/[^\d.,]/g, ''))} inputMode="decimal" placeholder="0" className={inputCls} style={{ ...inputStyle, width: 96 }} aria-label="Kwota darowizny" />
                <span>{pricingConfig.currency && pricingConfig.currency !== 'PLN' ? pricingConfig.currency : 'zł'}</span>
                <span className="text-xs" style={{ color: 'var(--faint)' }}>(doliczana po rabatach i kwocie ręcznej; puste = brak)</span>
              </div>
            </section>
          )}

          {/* Opcje */}
          {(showTransport || showBedding) && (
            <section className="flex flex-col gap-2">
              <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Opcje</p>
              {showTransport && (
                <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>
                  <input type="checkbox" checked={options.transport} onChange={(e) => setOptions({ ...options, transport: e.target.checked })} className="accent-[var(--brand)] w-4 h-4" /> Transport
                </label>
              )}
              {showBedding && (
                <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>
                  <input type="checkbox" checked={options.bedding} onChange={(e) => setOptions({ ...options, bedding: e.target.checked })} className="accent-[var(--brand)] w-4 h-4" /> Pościel
                </label>
              )}
            </section>
          )}

          {/* Dodatki z limitem (np. dostawka, łóżeczko turystyczne) */}
          {(addonDefs.length > 0 || Object.keys(addons).length > 0) && (
            <section className="flex flex-col gap-2">
              <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Dodatki z limitem</p>
              {addonDefs.map((a) => (
                <div key={a.id} className="flex items-center gap-3 text-sm" style={{ color: 'var(--ink)' }}>
                  <input
                    value={addons[a.id] ? String(addons[a.id]) : ''}
                    onChange={(e) => setAddonQty(a.id, e.target.value)}
                    inputMode="numeric"
                    placeholder="0"
                    aria-label={`Liczba sztuk: ${addonLabel(a.name)}`}
                    className={inputCls}
                    style={{ ...inputStyle, width: 64 }}
                  />
                  <span className="flex-1">
                    {addonLabel(a.name)}
                    <span className="block text-xs" style={{ color: 'var(--muted)' }}>
                      {addonLimit(a) ? `limit w evencie: ${addonLimit(a)} szt.` : 'bez limitu'} · {addonPrice(a) > 0 ? `${money(addonPrice(a))} / szt.` : 'bezpłatnie'}
                      {a.childUnderAge ? ` · w formularzu tylko przy dziecku poniżej ${a.childUnderAge} lat` : ''}
                    </span>
                  </span>
                </div>
              ))}
              {Object.keys(addons).filter((id) => !addonDefs.some((d) => d.id === id)).map((id) => (
                <p key={id} className="text-xs" style={{ color: 'var(--warn)' }}>
                  Zgłoszenie ma dodatek „{id}” ({addons[id]} szt.), którego nie ma już w ustawieniach eventu. Zapis ze zmianą dodatków usunie go ze zgłoszenia.
                </p>
              ))}
              <p className="text-xs" style={{ color: 'var(--faint)' }}>
                Wpisz liczbę sztuk (puste = brak). Gdy limit jest wyczerpany, panel zapyta, czy go przekroczyć. Zajętość i kolejność: Zgłoszenia ▸ „Diety i dodatki”.
              </p>
              {overLimitAsk && (
                <div className="px-4 py-3 rounded-[12px] text-sm flex flex-col gap-2" role="alert" style={{ background: 'var(--warn-soft)', color: 'var(--ink)', border: '1px solid var(--warn)' }}>
                  <span><strong>Limit dodatku jest wyczerpany.</strong> {overLimitAsk.replace(/ Odznacz go.*$| Zmniejsz liczbę.*$/, '')} Nic nie zostało zapisane.</span>
                  <span>Możesz świadomie przekroczyć limit — wtedy to Ty odpowiadasz za zapewnienie dodatkowej sztuki w ośrodku.</span>
                  <div className="flex gap-2">
                    <Button size="sm" onClick={() => { void handleSave(true) }} disabled={saving || stalePanel}>Zapisz mimo limitu</Button>
                    <Button size="sm" variant="outline" onClick={() => setOverLimitAsk(null)} disabled={saving}>Anuluj</Button>
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Cena — rozbicie i ręczna korekta */}
          {!pricingConfig.free && priced && (
            <section className="flex flex-col gap-2">
              <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Cena</p>
              {currencyChoices.length > 1 && (
                <div className="flex flex-col gap-1 rounded-[12px] px-3 py-2 text-sm" style={{ border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)' }}>
                  <div className="flex items-center gap-2 flex-wrap">
                    <span>Waluta zgłoszenia</span>
                    <select
                      value={regCurrency}
                      aria-label="Waluta zgłoszenia"
                      className={inputCls}
                      style={{ ...inputStyle, width: 110 }}
                      onChange={(e) => {
                        const next = e.target.value as CurrencyCode
                        if (next === regCurrency) return
                        if (next !== origCurrency && (registration.paidAmount ?? 0) > 0) {
                          setError(`Nie można zmienić waluty: to zgłoszenie ma już zaksięgowane wpłaty w ${origCurrency}. Zwróć albo cofnij te wpłaty w zakładce „Płatności” albo anuluj zgłoszenie i utwórz nowe w walucie ${next}.`)
                          return
                        }
                        if (next !== origCurrency && !window.confirm(
                          `Zmienić walutę zgłoszenia z ${origCurrency} na ${next}?\n\nCena, harmonogram wpłat, dodatki i maile będą liczone z cennika ${next} (stałe kwoty, bez przeliczania po kursie). ` +
                          `Rabat kwotowy, kwota końcowa wpisana ręcznie i darowizna NIE są przeliczane — sprawdź je poniżej, bo od teraz oznaczają kwoty w ${next}.\n\nZmiana zostanie zapisana po kliknięciu „Zapisz”.`,
                        )) return
                        setError(null)
                        setRegCurrency(next)
                      }}
                    >
                      {currencyChoices.map((c) => <option key={c} value={c}>{c}</option>)}
                    </select>
                    {regCurrency !== origCurrency && (
                      <span className="text-xs font-semibold" style={{ color: 'var(--warn)' }}>zmiana z {origCurrency} — niezapisana</span>
                    )}
                  </div>
                  <span className="text-xs" style={{ color: 'var(--muted)' }}>
                    Ustalona przy rejestracji z kraju zamieszkania gościa. Zmiana przelicza zgłoszenie wg cennika wybranej waluty; niemożliwa, gdy są już zaksięgowane wpłaty.
                  </span>
                </div>
              )}
              <div className="rounded-[12px] overflow-hidden text-sm" style={{ border: '1px solid var(--border)', background: 'var(--surface)' }}>
                {participants.map((p, i) => {
                  const l = lineFor(i)
                  return (
                    <div key={p.id} className="flex items-start justify-between gap-3 px-3 py-2" style={{ borderTop: i ? '1px solid var(--border)' : 'none' }}>
                      <div className="flex flex-col">
                        <span style={{ color: 'var(--ink)' }}>
                          {p.firstName.trim() || `Osoba ${i + 1}`}{' '}
                          <span className="text-xs" style={{ color: 'var(--muted)' }}>
                            {p.type === 'child' ? `dziecko, ${parseInt(p.age) || 0} l.` : 'dorosły'}
                          </span>
                        </span>
                        {l && (
                          <span className="text-xs" style={{ color: 'var(--muted)' }}>
                            formacja {money(l.formation)} · {l.roomId === '' ? 'bez noclegu' : `nocleg ${money(l.accommodation)}`} · wyżywienie {money(l.meals)}
                          </span>
                        )}
                      </div>
                      <span className="font-semibold whitespace-nowrap" style={{ color: 'var(--ink)' }}>{money(l?.total ?? 0)}</span>
                    </div>
                  )
                })}
                {priced.result.options > 0 && (
                  <div className="flex justify-between px-3 py-2" style={{ borderTop: '1px solid var(--border)', color: 'var(--muted)' }}>
                    <span>Opcje</span><span>{money(priced.result.options)}</span>
                  </div>
                )}
                {priced.result.discount > 0 && (
                  <div className="flex justify-between px-3 py-2" style={{ borderTop: '1px solid var(--border)', color: 'var(--muted)' }}>
                    <span>Kod rabatowy {registration.discountCode}</span><span>−{money(priced.result.discount)}</span>
                  </div>
                )}
                <div className="flex justify-between px-3 py-2" style={{ borderTop: '1px solid var(--border)', color: 'var(--muted)' }}>
                  <span>Wg cennika</span><span>{money(priced.result.subtotal - priced.result.discount)}</span>
                </div>
              </div>
              <p className="text-xs" style={{ color: 'var(--muted)' }}>
                Cena liczy się z aktualnego cennika eventu (zniżki dziecięce, pokoje). Jeśli trzeba inaczej — korekta:
              </p>
              <div className="flex items-center gap-2 flex-wrap text-sm" style={{ color: 'var(--ink)' }}>
                <span>Rabat</span>
                <input value={adjPct} onChange={(e) => setAdjPct(e.target.value.replace(/[^\d.,]/g, ''))} inputMode="decimal" placeholder="0" className={inputCls} style={{ ...inputStyle, width: 64 }} aria-label="Rabat w %" />
                <span>%</span>
                <span style={{ color: 'var(--faint)' }}>i/lub</span>
                <input value={adjAmount} onChange={(e) => setAdjAmount(e.target.value.replace(/[^\d.,]/g, ''))} inputMode="decimal" placeholder="0" className={inputCls} style={{ ...inputStyle, width: 80 }} aria-label="Rabat kwotowy" />
                <span>{pricingConfig.currency && pricingConfig.currency !== 'PLN' ? pricingConfig.currency : 'zł'}</span>
              </div>
              <div className="flex items-center gap-2 flex-wrap text-sm" style={{ color: 'var(--ink)' }}>
                <span>albo kwota końcowa</span>
                <input value={adjOverride} onChange={(e) => setAdjOverride(e.target.value.replace(/[^\d.,]/g, ''))} inputMode="decimal" placeholder="—" className={inputCls} style={{ ...inputStyle, width: 96 }} aria-label="Kwota końcowa" />
                <span>{pricingConfig.currency && pricingConfig.currency !== 'PLN' ? pricingConfig.currency : 'zł'}</span>
                <span className="text-xs" style={{ color: 'var(--faint)' }}>(zastępuje wyliczenie)</span>
              </div>
              <input value={adjNote} onChange={(e) => setAdjNote(e.target.value)} placeholder="Powód korekty, np. rabat rodzinny, zgłoszenie sprzed zmian w cenniku" className={inputCls} style={inputStyle} />
              {(priced.result.donation ?? 0) > 0 && (
                <div className="flex justify-between text-sm px-1" style={{ color: 'var(--muted)' }}>
                  <span>Darowizna</span><span>+{money(priced.result.donation ?? 0)}</span>
                </div>
              )}
              <div className="flex justify-between text-sm font-semibold px-1" style={{ color: 'var(--ink)' }}>
                <span>Do zapłaty{priced.result.overridden ? ' (kwota ręczna)' : priced.result.manualAdjustment ? ` (rabat −${money(priced.result.manualAdjustment)})` : ''}</span>
                <span>{money(total)}</span>
              </div>
              <p className="text-xs" style={{ color: 'var(--faint)' }}>
                Zapisana teraz w zgłoszeniu: {money(registration.totalPrice)}. Korekta zostaje przy zgłoszeniu — także gdy gość później zmieni nocleg.
              </p>
            </section>
          )}

          {/* Uwagi dietetyczne */}
          <section className="flex flex-col gap-1.5">
            <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Uwagi / dieta</p>
            <textarea value={dietaryNotes} onChange={(e) => setDietaryNotes(e.target.value)} rows={2} className={inputCls} style={{ ...inputStyle, resize: 'vertical' }} placeholder="alergie, dieta, uwagi…" />
          </section>

          {overCapAsk && (
            <div className="px-4 py-3 rounded-[12px] text-sm flex flex-col gap-2" role="alert" data-testid="over-capacity-ask" style={{ background: 'var(--warn-soft)', color: 'var(--ink)', border: '1px solid var(--warn)' }}>
              <span><strong>To przekroczy limit miejsc{typeof overCapAsk.overBy === 'number' ? ` o ${overCapAsk.overBy}` : ''}.</strong> {overCapAsk.message} Nic nie zostało zapisane.</span>
              <span>Możesz świadomie dodać osoby ponad twardy limit — goście z listy oczekujących nie dostaną przez to miejsca, a licznik pokaże przekroczenie.</span>
              <div className="flex gap-2">
                <Button size="sm" onClick={() => { void handleSave(overCapAsk.addons, true) }} disabled={saving || stalePanel}>Zapisz ponad limit</Button>
                <Button size="sm" variant="outline" onClick={() => setOverCapAsk(null)} disabled={saving}>Anuluj</Button>
              </div>
            </div>
          )}
          {error && (
            <div className="px-4 py-3 rounded-[12px] text-sm" style={{ background: 'var(--err-soft)', color: 'var(--err)', border: '1px solid var(--err)' }}>
              {error}
            </div>
          )}
          {stalePanel && (
            <div className="px-4 py-3 rounded-[12px] text-sm" role="alert" style={{ background: 'var(--warn-soft)', color: 'var(--ink)', border: '1px solid var(--warn)' }}>
              {STALE_SAVE_MESSAGE}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 flex items-center justify-between gap-3" style={{ borderTop: '1px solid var(--border)' }}>
          <div className="text-sm" style={{ color: 'var(--muted)' }}>
            Nowa kwota: <span className="font-bold" style={{ color: 'var(--ink)' }}>{money(total)}</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={onClose} disabled={saving}>Anuluj</Button>
            <Button onClick={() => { void handleSave() }} disabled={saving || stalePanel} title={stalePanel ? STALE_SAVE_MESSAGE : undefined}>{saving ? 'Zapisuję…' : 'Zapisz zmiany'}</Button>
          </div>
        </div>
      </div>
    </div>
  )
}
