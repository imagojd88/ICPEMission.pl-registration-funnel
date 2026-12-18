import { useCallback, useEffect, useState } from 'react'
import { X, Eye, Pin } from 'lucide-react'
import Button from '@/components/ui/Button'
import {
  getAdminCard, patchAdminPerson, patchTravelLeg, revealPassport, deleteAdminPassport, addCardNote, patchCardNote, deleteCardNote,
  type AdminCard, type AdminCardPerson, type DietStatusValue,
} from '@/lib/cardApi'
import { countryName, countryOptions } from '@/lib/countries'
import type { TransportHelp } from '@icpe/shared'

type Tab = 'people' | 'travel' | 'notes' | 'log'

const inputStyle = { background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--ink)' } as const
const inputCls = 'rounded-[10px] border px-3 py-2 text-sm'
const DIET_PL: Record<string, string> = { PENDING: 'czeka', ACCEPTED: 'zaakceptowana', NEEDS_CONTACT: 'prośba o kontakt' }
const MODE_PL: Record<string, string> = { PLANE: 'samolot', TRAIN: 'pociąg', BUS: 'autokar', CAR: 'samochód', OTHER: 'inne' }
const MISSING_PL: Record<string, string> = { arrival: 'przyjazd', departure: 'wyjazd', citizenship: 'obywatelstwo', passport: 'paszport' }
const SECTION_PL: Record<string, string> = {
  TRAVEL: 'Podróż', DOCUMENT: 'Paszport', CITIZENSHIP: 'Obywatelstwo', DIET: 'Dieta', NOTE: 'Notatka', DOC_REVEAL: 'Odsłonięto numer paszportu',
}

/**
 * Karta uczestnika w panelu (docs/24): osoby (obywatelstwo, paszport zamaskowany, dieta z akceptacją), podróż i prośby
 * o transport, notatki (wewnętrzne / dla gościa), dziennik zmian. Pełny numer paszportu — przycisk „Pokaż” (rola ADMIN,
 * zapis w dzienniku); nie trafia do schowka ani do eksportów.
 */
export default function AdminCardModal({ registrationId, title, onClose }: { registrationId: string; title: string; onClose: () => void }) {
  const [card, setCard] = useState<AdminCard | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>('people')
  const [busy, setBusy] = useState(false)
  const [revealed, setRevealed] = useState<Record<string, string>>({})

  const load = useCallback(() => {
    setError(null)
    getAdminCard(registrationId).then(setCard).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [registrationId])
  useEffect(() => { load() }, [load])

  const run = async (fn: () => Promise<AdminCard>) => {
    setBusy(true)
    setError(null)
    try { setCard(await fn()) } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }

  return (
    <div className="fixed inset-0 z-50 flex justify-end" style={{ background: 'rgba(0,0,0,0.35)' }} onClick={onClose}>
      <div className="h-full w-full max-w-[640px] overflow-y-auto flex flex-col gap-4 p-5" style={{ background: 'var(--bg)' }} onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Karta uczestnika">
        <div className="flex items-center gap-2">
          <p className="font-bold flex-1" style={{ color: 'var(--ink)' }}>Karta uczestnika — {title}</p>
          <button type="button" onClick={onClose} aria-label="Zamknij" style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)' }}><X size={18} /></button>
        </div>
        {error && <p className="text-sm" role="alert" style={{ color: 'var(--err)' }}>{error}</p>}
        {!card && !error && <p className="text-sm" style={{ color: 'var(--faint)' }}>Wczytywanie…</p>}
        {card && (
          <>
            {!card.enabled && <p className="text-xs" style={{ color: 'var(--warn)' }}>Karta jest wyłączona w tym evencie — gość jej nie widzi (Edytuj event ▸ Karta uczestnika).</p>}
            <div className="rounded-[12px] border px-4 py-3 text-sm flex flex-col gap-1" style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)' }}>
              <span>Kompletność: <strong>{card.completeness.done}/{card.completeness.total}</strong>{card.dueState === 'overdue' ? ' · termin minął' : ''}</span>
              {!card.completeness.complete && (
                <span className="text-xs" style={{ color: 'var(--muted)' }}>
                  brakuje: {card.completeness.missing.map((m) => `${MISSING_PL[m.key]}${m.participantId ? ` (${card.people.find((p) => p.participantId === m.participantId)?.name ?? ''})` : ''}`).join(', ')}
                </span>
              )}
              <span className="text-xs" style={{ color: 'var(--muted)' }}>
                Pokój: {card.roomLabel || '—'} {card.roomLabel ? (card.roomVisibleToGuest ? '(gość go widzi)' : '(gość jeszcze nie widzi)') : ''} · zmiana w zakładce „Zakwaterowanie”
              </span>
            </div>
            <div className="flex gap-1.5 flex-wrap">
              {([
                ['people', 'Osoby i diety'],
                ['travel', `Podróż${card.flags.transportRequested ? ` (${card.flags.transportRequested})` : ''}`],
                ['notes', `Notatki (${card.notes.length})`],
                ['log', 'Historia'],
              ] as Array<[Tab, string]>).map(([id, label]) => (
                <button key={id} type="button" onClick={() => setTab(id)} className="text-sm px-3 py-1.5 rounded-[10px] border" style={{ background: tab === id ? 'var(--brand-soft)' : 'var(--surface)', borderColor: tab === id ? 'var(--brand)' : 'var(--border)', color: tab === id ? 'var(--brand)' : 'var(--ink)', cursor: 'pointer' }}>
                  {label}
                </button>
              ))}
            </div>

            {tab === 'people' && card.people.map((p) => (
              <PersonAdmin
                key={p.participantId}
                p={p}
                card={card}
                busy={busy}
                revealed={revealed[p.participantId]}
                onPatch={(body) => run(() => patchAdminPerson(p.participantId, body))}
                onReveal={async () => {
                  try { const r = await revealPassport(p.participantId); setRevealed((x) => ({ ...x, [p.participantId]: r.number })) } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
                }}
                onDeletePassport={() => { if (window.confirm(`Usunąć dane paszportu: ${p.name}? Gość będzie musiał wpisać je ponownie.`)) void run(() => deleteAdminPassport(p.participantId)) }}
              />
            ))}

            {tab === 'travel' && (
              <div className="flex flex-col gap-2">
                {card.legs.length === 0 && <p className="text-sm" style={{ color: 'var(--muted)' }}>Gość nie podał jeszcze danych podróży.</p>}
                {card.legs.map((l) => (
                  <LegAdmin key={l.id} leg={l} card={card} busy={busy} onPatch={(body) => run(() => patchTravelLeg(l.id, body))} />
                ))}
              </div>
            )}

            {tab === 'notes' && <NotesAdmin card={card} busy={busy} registrationId={registrationId} run={run} />}

            {tab === 'log' && (
              <div className="flex flex-col gap-1 text-sm">
                {card.log.length === 0 && <p style={{ color: 'var(--muted)' }}>Brak zmian.</p>}
                {card.log.map((e) => (
                  <div key={e.id} className="flex gap-2" style={{ color: 'var(--ink)' }}>
                    <span className="text-xs whitespace-nowrap" style={{ color: 'var(--muted)' }}>{new Date(e.createdAt).toLocaleString('pl-PL')}</span>
                    <span>
                      {SECTION_PL[e.section] ?? e.section} · {e.action}
                      {e.participantId ? ` · ${card.people.find((p) => p.participantId === e.participantId)?.name ?? ''}` : ''}
                      {' — '}{e.actor === 'guest' ? 'gość' : e.actor}
                      {e.afterDeadline && <span style={{ color: 'var(--warn)' }}> (po terminie)</span>}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function PersonAdmin({
  p, card, busy, revealed, onPatch, onReveal, onDeletePassport,
}: {
  p: AdminCardPerson
  card: AdminCard
  busy: boolean
  revealed?: string
  onPatch: (body: { citizenship?: string | null; passportRequested?: boolean | null; dietary?: string | null; dietStatus?: DietStatusValue; dietReviewNote?: string | null }) => void
  onReveal: () => void
  onDeletePassport: () => void
}) {
  const [note, setNote] = useState(p.dietReviewNote ?? '')
  const [diet, setDiet] = useState(p.dietary ?? '')
  const opts = countryOptions('pl')
  useEffect(() => { setNote(p.dietReviewNote ?? ''); setDiet(p.dietary ?? '') }, [p.dietReviewNote, p.dietary])
  const docs = card.config.documents.enabled
  return (
    <div className="rounded-[12px] border p-4 flex flex-col gap-3" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
      <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>{p.name}{p.child && p.age != null ? ` (${p.age} l.)` : ''}</p>

      <div className="flex flex-col gap-1.5">
        <span className="text-xs font-semibold" style={{ color: 'var(--muted)' }}>
          Dieta{p.dietary && p.dietStatus ? ` — ${DIET_PL[p.dietStatus]}` : ''}{p.dietReviewedBy ? ` (${p.dietReviewedBy})` : ''}
        </span>
        <div className="flex gap-2">
          <input className={`${inputCls} flex-1`} style={inputStyle} value={diet} placeholder="brak" onChange={(e) => setDiet(e.target.value)} />
          {diet !== (p.dietary ?? '') && <Button size="sm" disabled={busy} onClick={() => onPatch({ dietary: diet })}>Zapisz dietę</Button>}
        </div>
        {p.dietary && card.config.diets.review && (
          <>
            <div className="flex gap-2 flex-wrap">
              <Button size="sm" disabled={busy || p.dietStatus === 'ACCEPTED'} onClick={() => onPatch({ dietStatus: 'ACCEPTED', dietReviewNote: null })}>Akceptuj</Button>
              <Button size="sm" variant="outline" disabled={busy} onClick={() => onPatch({ dietStatus: 'NEEDS_CONTACT', dietReviewNote: note || null })}>Poproś o kontakt</Button>
              {p.dietStatus !== 'PENDING' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => onPatch({ dietStatus: 'PENDING' })}>Cofnij do „czeka”</Button>}
            </div>
            <input className={inputCls} style={inputStyle} value={note} placeholder="Komentarz dla gościa przy „Poproś o kontakt” (widoczny na jego karcie)" onChange={(e) => setNote(e.target.value)} />
          </>
        )}
      </div>

      {docs && (
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold" style={{ color: 'var(--muted)' }}>Obywatelstwo</span>
          <select className={inputCls} style={inputStyle} value={p.citizenship ?? ''} disabled={busy} onChange={(e) => onPatch({ citizenship: e.target.value || null })}>
            <option value="">— nie podano{card.citizenshipSuggested ? ` (kraj zamieszkania: ${countryName(card.citizenshipSuggested, 'pl')})` : ''} —</option>
            {opts.common.map((o) => <option key={`c-${o.code}`} value={o.code}>{o.name}</option>)}
            <option disabled>──────────</option>
            {opts.rest.map((o) => <option key={o.code} value={o.code}>{o.name}</option>)}
          </select>
          <label className="text-xs flex items-center gap-2" style={{ color: 'var(--muted)' }}>
            Paszport:
            <select className={inputCls} style={inputStyle} value={p.passportRequested === true ? 'yes' : p.passportRequested === false ? 'no' : 'auto'} disabled={busy} onChange={(e) => onPatch({ passportRequested: e.target.value === 'yes' ? true : e.target.value === 'no' ? false : null })}>
              <option value="auto">automatycznie (obcokrajowiec = tak)</option>
              <option value="yes">poproś o paszport (wyjątek)</option>
              <option value="no">nie wymagaj (wyjątek)</option>
            </select>
            {p.needsPassport ? 'zbieramy' : 'nie zbieramy'}
          </label>
          {p.passport ? (
            <div className="text-sm flex flex-col gap-1" style={{ color: 'var(--ink)' }}>
              <span className="flex items-center gap-2 flex-wrap">
                <span className="font-mono">{revealed ?? p.passport.masked}</span>
                {!revealed && <Button size="sm" variant="outline" onClick={onReveal}><Eye size={13} /> Pokaż numer</Button>}
                <Button size="sm" variant="ghost" onClick={onDeletePassport}>Usuń</Button>
              </span>
              <span className="text-xs" style={{ color: 'var(--muted)' }}>
                {[p.passport.issuingCountry && `kraj: ${countryName(p.passport.issuingCountry, 'pl')}`, p.passport.expiresOn && `ważny do ${p.passport.expiresOn}`, p.passport.nameAsInDoc, p.passport.birthDate && `ur. ${p.passport.birthDate}`].filter(Boolean).join(' · ')}
              </span>
              {p.passport.expiresBeforeEvent && <span className="text-xs" style={{ color: 'var(--warn)' }}>Paszport traci ważność przed końcem wydarzenia.</span>}
              {revealed && <span className="text-xs" style={{ color: 'var(--faint)' }}>Odsłonięcie zapisano w historii karty.</span>}
            </div>
          ) : p.needsPassport ? (
            <span className="text-xs" style={{ color: 'var(--warn)' }}>Brak danych paszportu.</span>
          ) : null}
        </div>
      )}
    </div>
  )
}

function LegAdmin({ leg, card, busy, onPatch }: { leg: AdminCard['legs'][number]; card: AdminCard; busy: boolean; onPatch: (body: { transportHelp?: TransportHelp; transportNote?: string }) => void }) {
  const [note, setNote] = useState(leg.transportNote ?? '')
  useEffect(() => { setNote(leg.transportNote ?? '') }, [leg.transportNote])
  const who = leg.participantIds.length ? leg.participantIds.map((id) => card.people.find((p) => p.participantId === id)?.name).join(', ') : 'wszyscy'
  const needs = leg.transportNeeds
  return (
    <div className="rounded-[12px] border p-4 flex flex-col gap-2 text-sm" style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)' }}>
      <span className="font-semibold">{leg.direction === 'ARRIVAL' ? 'Przyjazd' : 'Wyjazd'}: {leg.localTime.replace('T', ', ')}</span>
      <span className="text-xs" style={{ color: 'var(--muted)' }}>{[MODE_PL[leg.mode], leg.airport, leg.flightNo, leg.fromPlace].filter(Boolean).join(' · ')} — {who}</span>
      {leg.note && <span className="text-xs">Uwagi gościa: {leg.note}</span>}
      {leg.transportHelp !== 'NONE' && (
        <span className="text-xs">
          Prośba o transport: {leg.transportPersons ?? '?'} os.
          {needs?.childSeats ? `, foteliki: ${needs.childSeats}` : ''}{needs?.boosters ? `, podstawki: ${needs.boosters}` : ''}{needs?.bigLuggage ? `, duży bagaż: ${needs.bigLuggage}` : ''}{needs?.wheelchair ? ', wózek' : ''}
        </span>
      )}
      <div className="flex gap-2 items-center flex-wrap">
        <select className={inputCls} style={inputStyle} value={leg.transportHelp} disabled={busy} onChange={(e) => onPatch({ transportHelp: e.target.value as TransportHelp })}>
          <option value="NONE">bez prośby o transport</option>
          <option value="REQUESTED">prośba zgłoszona</option>
          <option value="HANDLED">załatwione</option>
        </select>
        <input className={`${inputCls} flex-1`} style={inputStyle} value={note} placeholder="Notatka organizatora (np. przekazano do partnera 3.06)" onChange={(e) => setNote(e.target.value)} />
        {note !== (leg.transportNote ?? '') && <Button size="sm" disabled={busy} onClick={() => onPatch({ transportNote: note })}>Zapisz</Button>}
      </div>
      <span className="text-xs" style={{ color: 'var(--faint)' }}>Ostatnia zmiana: {leg.updatedBy === 'guest' ? 'gość' : leg.updatedBy}, {new Date(leg.updatedAt).toLocaleString('pl-PL')}</span>
    </div>
  )
}

function NotesAdmin({ card, busy, registrationId, run }: { card: AdminCard; busy: boolean; registrationId: string; run: (fn: () => Promise<AdminCard>) => Promise<void> }) {
  const [body, setBody] = useState('')
  const [guest, setGuest] = useState(false)
  const [desk, setDesk] = useState(false)
  return (
    <div className="flex flex-col gap-3">
      <div className="rounded-[12px] border p-4 flex flex-col gap-2" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
        <textarea className={inputCls} style={inputStyle} rows={3} value={body} placeholder="Treść notatki" onChange={(e) => setBody(e.target.value)} />
        <label className="text-sm flex items-center gap-2" style={{ color: 'var(--ink)' }}>
          <input type="checkbox" checked={guest} onChange={(e) => setGuest(e.target.checked)} /> widoczna dla gościa (zakładka „Wiadomości” na jego karcie)
        </label>
        <label className="text-sm flex items-center gap-2" style={{ color: 'var(--ink)' }}>
          <input type="checkbox" checked={desk} onChange={(e) => setDesk(e.target.checked)} /> pokaż w Recepcji
        </label>
        {guest && !card.config.notes.enabled && <span className="text-xs" style={{ color: 'var(--warn)' }}>Wiadomości na karcie są wyłączone w ustawieniach eventu — gość jej nie zobaczy, dopóki ich nie włączysz.</span>}
        <Button size="sm" className="self-start" disabled={busy || !body.trim()} onClick={() => { void run(() => addCardNote(registrationId, { body, visibility: guest ? 'GUEST' : 'INTERNAL', showAtDesk: desk })).then(() => { setBody(''); setGuest(false); setDesk(false) }) }}>
          Dodaj notatkę
        </Button>
      </div>
      {card.notes.map((n) => (
        <div key={n.id} className="rounded-[12px] border p-3 flex flex-col gap-1" style={{ borderColor: n.visibility === 'GUEST' ? 'var(--brand)' : 'var(--border)', background: 'var(--surface)' }}>
          <span className="text-xs flex items-center gap-2 flex-wrap" style={{ color: 'var(--muted)' }}>
            {n.pinned && <Pin size={12} />}
            {n.visibility === 'GUEST' ? 'dla gościa' : 'wewnętrzna'}{n.showAtDesk ? ' · w Recepcji' : ''} · {n.createdBy} · {new Date(n.createdAt).toLocaleString('pl-PL')}
            {n.visibility === 'GUEST' && (n.readByGuestAt ? ' · przeczytana' : ' · nieprzeczytana')}
          </span>
          <p className="text-sm whitespace-pre-wrap" style={{ color: 'var(--ink)' }}>{n.body}</p>
          <div className="flex gap-2">
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { void run(() => patchCardNote(n.id, { pinned: !n.pinned })) }}>{n.pinned ? 'Odepnij' : 'Przypnij'}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { if (window.confirm('Usunąć notatkę?')) void run(() => deleteCardNote(n.id)) }}>Usuń</Button>
          </div>
        </div>
      ))}
    </div>
  )
}
