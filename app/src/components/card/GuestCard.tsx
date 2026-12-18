import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2, AlertTriangle, Plane, Train, Bus, Car, MapPin, Mail, BedDouble } from 'lucide-react'
import { pickCardText, type TravelMode, type TravelDirection } from '@icpe/shared'
import '../../lib/cardI18n'
import {
  getGuestCard, saveGuestTravel, saveGuestPerson, saveGuestPassport, markGuestNotesRead, cardErrorCodes,
  type GuestCard as GuestCardData, type GuestCardResponse, type CardLeg, type GuestCardPerson, type PassportInputDto,
} from '../../lib/cardApi'
import { countryName, countryOptions } from '../../lib/countries'
import { bcp47 } from '../../lib/utils'

/**
 * Karta Uczestnika na stronie zgłoszenia `/z/:token` (docs/24). Pobiera się sama; gdy event nie ma włączonej karty
 * — nic nie pokazuje (strona wygląda jak dotąd). Termin karty jest umowny: po nim edycja nadal działa.
 * Celowo BEZ zdarzeń analityki (obywatelstwo, paszport, dieta, plany podróży to dane osobowe).
 */

type Tab = 'overview' | 'people' | 'travel' | 'messages'

const box = { border: '1px solid var(--border)', background: 'var(--surface)' } as const
const inputCls = 'w-full h-10 px-3 rounded-[10px] text-sm'
const inputStyle = { border: '1px solid var(--border)', background: 'var(--bg)', color: 'var(--ink)' } as const
const MODE_ICON: Record<TravelMode, typeof Plane> = { PLANE: Plane, TRAIN: Train, BUS: Bus, CAR: Car, OTHER: MapPin }

function Msg({ msg }: { msg: { kind: 'ok' | 'err'; text: string } | null }) {
  if (!msg) return null
  return (
    <p
      className="text-sm font-medium px-3 py-2.5 rounded-[10px]"
      role={msg.kind === 'err' ? 'alert' : 'status'}
      style={msg.kind === 'ok' ? { background: 'var(--ok-soft)', color: 'var(--ok)' } : { background: 'var(--err-soft)', color: 'var(--err)' }}
    >
      {msg.text}
    </p>
  )
}

function CountrySelect({ value, onChange, lng, placeholder, id }: { value: string; onChange: (v: string) => void; lng: string; placeholder: string; id?: string }) {
  const opts = useMemo(() => countryOptions(lng), [lng])
  return (
    <select id={id} className={inputCls} style={inputStyle} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{placeholder}</option>
      {opts.common.map((o) => <option key={`c-${o.code}`} value={o.code}>{o.name}</option>)}
      <option disabled>──────────</option>
      {opts.rest.map((o) => <option key={o.code} value={o.code}>{o.name}</option>)}
    </select>
  )
}

export default function GuestCard({ token }: { token: string }) {
  const { t, i18n } = useTranslation('card')
  const lng = i18n.language
  const [card, setCard] = useState<GuestCardData | null>(null)
  const [tab, setTab] = useState<Tab>('overview')
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  const apply = (r: GuestCardResponse) => setCard(r.enabled ? r : null)

  useEffect(() => {
    getGuestCard(token).then(apply).catch(() => setCard(null))
  }, [token])

  const unread = card?.notes.filter((n) => !n.read).length ?? 0
  useEffect(() => {
    if (tab === 'messages' && unread > 0) {
      markGuestNotesRead(token).then(() => setCard((c) => (c ? { ...c, notes: c.notes.map((n) => ({ ...n, read: true })) } : c))).catch(() => undefined)
    }
  }, [tab, unread, token])

  if (!card) return null

  const day = (iso: string | null | undefined) => {
    if (!iso) return ''
    const d = new Date(`${iso.slice(0, 10)}T12:00:00`)
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(bcp47(lng), { day: 'numeric', month: 'long', year: 'numeric' })
  }
  const readOnly = !!card.lock
  const nameOf = (pid?: string) => card.people.find((p) => p.participantId === pid)?.name ?? ''
  const errText = (e: unknown) => {
    const codes = cardErrorCodes(e)
    const known = codes.filter((c) => i18n.exists(`card:err_${c}`))
    return known.length ? known.map((c) => t(`err_${c}`)).join(' ') : t('save_error')
  }
  const showTravel = !!card.config.travel
  const pct = card.completeness.total ? Math.round((card.completeness.done / card.completeness.total) * 100) : 100

  const tabs: Array<{ id: Tab; label: string; show: boolean }> = [
    { id: 'overview', label: t('tab_overview'), show: true },
    { id: 'people', label: t('tab_people'), show: true },
    { id: 'travel', label: t('tab_travel'), show: showTravel },
    { id: 'messages', label: unread ? `${t('tab_messages')} (${unread})` : t('tab_messages'), show: true },
  ]

  return (
    <div className="flex flex-col gap-3" data-section="participant-card">
      <h2 className="text-base font-semibold" style={{ color: 'var(--ink)' }}>{t('title')}</h2>

      <div className="rounded-[15px] px-4 py-3 flex flex-col gap-2" style={box}>
        {card.completeness.complete ? (
          <p className="text-sm flex items-center gap-2" style={{ color: 'var(--ok)' }}><CheckCircle2 size={16} /> {t('complete')}</p>
        ) : (
          <>
            <div className="flex justify-between text-xs" style={{ color: 'var(--muted)' }}>
              <span>{t('progress', { done: card.completeness.done, total: card.completeness.total })}</span>
              <span>{pct}%</span>
            </div>
            <div className="h-2 rounded-full overflow-hidden" style={{ background: 'var(--surface-2)' }}>
              <div className="h-full rounded-full" style={{ width: `${pct}%`, background: 'var(--brand)' }} />
            </div>
            {card.dueState !== 'none' && card.config.dueDate && (
              <p className="text-xs" style={{ color: card.dueState === 'overdue' ? 'var(--warn)' : 'var(--muted)' }}>
                {t(`due_${card.dueState}`, { date: day(card.config.dueDate) })}
              </p>
            )}
          </>
        )}
        {card.lock && <p className="text-xs" style={{ color: 'var(--muted)' }}>{t(`lock_${card.lock}`)}</p>}
      </div>

      <div className="flex gap-1.5 flex-wrap" role="tablist">
        {tabs.filter((x) => x.show).map((x) => (
          <button
            key={x.id}
            role="tab"
            aria-selected={tab === x.id}
            onClick={() => { setTab(x.id); setMsg(null) }}
            className="h-8 px-3 rounded-full text-sm font-medium"
            style={tab === x.id ? { background: 'var(--brand)', color: '#fff' } : { background: 'var(--surface-2)', color: 'var(--ink)' }}
          >
            {x.label}
          </button>
        ))}
      </div>

      {tab === 'overview' && (
        <div className="flex flex-col gap-3">
          <p className="text-sm" style={{ color: 'var(--muted)' }}>{t('intro')}</p>
          {!card.completeness.complete && (
            <div className="rounded-[15px] px-4 py-3 flex flex-col gap-1" style={box}>
              <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>{t('missing')}</span>
              {card.completeness.missing.map((m, i) => (
                <button
                  key={i}
                  className="text-sm text-left flex items-center gap-2"
                  style={{ color: 'var(--ink)' }}
                  onClick={() => setTab(m.key === 'arrival' || m.key === 'departure' ? 'travel' : 'people')}
                >
                  <AlertTriangle size={14} style={{ color: 'var(--warn)' }} /> {t(`missing_${m.key}`, { name: nameOf(m.participantId) })}
                </button>
              ))}
            </div>
          )}
          {card.room && (
            <div className="rounded-[15px] px-4 py-3 flex items-center gap-2 text-sm" style={{ ...box, color: 'var(--ink)' }}>
              <BedDouble size={16} style={{ color: 'var(--brand)' }} /> {t('room')}: <strong>{card.room.label}</strong>
            </div>
          )}
          <LegsSummary card={card} lng={lng} day={day} />
          {card.config.diets.review && card.people.some((p) => p.dietary) && (
            <div className="rounded-[15px] px-4 py-3 flex flex-col gap-1" style={box}>
              <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--muted)' }}>{t('diets_title')}</span>
              {card.people.filter((p) => p.dietary).map((p) => <DietLine key={p.participantId} p={p} />)}
            </div>
          )}
          <p className="text-xs" style={{ color: 'var(--muted)' }}>{t('privacy')}</p>
        </div>
      )}

      {tab === 'people' && (
        <div className="flex flex-col gap-3">
          {card.people.map((p) => (
            <PersonCard
              key={p.participantId}
              p={p}
              card={card}
              readOnly={readOnly}
              lng={lng}
              onSaveCitizenship={async (c) => {
                setMsg(null)
                try { apply(await saveGuestPerson(token, p.participantId, { citizenship: c })); setMsg({ kind: 'ok', text: t('saved') }) } catch (e) { setMsg({ kind: 'err', text: errText(e) }) }
              }}
              onSavePassport={async (dto) => {
                setMsg(null)
                try { apply(await saveGuestPassport(token, p.participantId, dto)); setMsg({ kind: 'ok', text: t('saved') }); return true } catch (e) { setMsg({ kind: 'err', text: errText(e) }); return false }
              }}
            />
          ))}
          <Msg msg={msg} />
        </div>
      )}

      {tab === 'travel' && showTravel && (
        <TravelEditor
          card={card}
          readOnly={readOnly}
          lng={lng}
          day={day}
          onSave={async (legs) => {
            setMsg(null)
            try { apply(await saveGuestTravel(token, legs)); setMsg({ kind: 'ok', text: t('saved') }); return true } catch (e) { setMsg({ kind: 'err', text: errText(e) }); return false }
          }}
          msg={msg}
        />
      )}

      {tab === 'messages' && (
        <div className="flex flex-col gap-2">
          {card.notes.length === 0 && <p className="text-sm" style={{ color: 'var(--muted)' }}>{t('messages_none')}</p>}
          {card.notes.map((n) => (
            <div key={n.id} className="rounded-[15px] px-4 py-3 flex flex-col gap-1" style={box}>
              <span className="text-xs flex items-center gap-1.5" style={{ color: 'var(--muted)' }}>
                <Mail size={12} /> {day(n.createdAt)} {!n.read && <strong style={{ color: 'var(--brand)' }}>· {t('message_new')}</strong>}
              </span>
              <p className="text-sm whitespace-pre-wrap" style={{ color: 'var(--ink)' }}>{n.body}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function DietLine({ p, withName = true }: { p: GuestCardPerson; withName?: boolean }) {
  const { t } = useTranslation('card')
  const color = p.dietStatus === 'ACCEPTED' ? 'var(--ok)' : p.dietStatus === 'NEEDS_CONTACT' ? 'var(--warn)' : 'var(--muted)'
  return (
    <div className="text-sm flex flex-col" style={{ color: 'var(--ink)' }}>
      <span>
        {withName ? `${p.name}: ` : `${t('diets_title')}: `}{p.dietary || t('diet_none')}
        {p.dietary && p.dietStatus && <span style={{ color }}> · {t(`diet_${p.dietStatus}`)}</span>}
      </span>
      {p.dietStatus === 'NEEDS_CONTACT' && p.dietReviewNote && <span className="text-xs" style={{ color: 'var(--warn)' }}>{p.dietReviewNote}</span>}
    </div>
  )
}

function LegsSummary({ card, lng, day }: { card: GuestCardData; lng: string; day: (s: string) => string }) {
  const { t } = useTranslation('card')
  if (!card.config.travel) return null
  if (!card.legs.length) return <p className="text-sm" style={{ color: 'var(--muted)' }}>{t('no_legs')}</p>
  return (
    <div className="rounded-[15px] px-4 py-3 flex flex-col gap-2" style={box}>
      {card.legs.map((l) => <LegLine key={l.id ?? l.localTime} leg={l} card={card} lng={lng} day={day} />)}
    </div>
  )
}

function LegLine({ leg, card, lng, day }: { leg: CardLeg; card: GuestCardData; lng: string; day: (s: string) => string }) {
  const { t } = useTranslation('card')
  const Icon = MODE_ICON[leg.mode] ?? MapPin
  const airport = leg.airport && leg.airport !== 'OTHER'
    ? pickCardText(card.config.travel?.airports.find((a) => a.code === leg.airport)?.label ?? null, lng) || leg.airport
    : ''
  const who = leg.participantIds.length
    ? leg.participantIds.map((id) => card.people.find((p) => p.participantId === id)?.name).filter(Boolean).join(', ')
    : t('everyone')
  return (
    <div className="flex flex-col gap-0.5 text-sm" style={{ color: 'var(--ink)' }}>
      <span className="flex items-center gap-2 font-medium">
        <Icon size={14} style={{ color: 'var(--brand)' }} />
        {t(leg.direction === 'ARRIVAL' ? 'arrival' : 'departure')}: {day(leg.localTime)}, {leg.localTime.slice(11, 16)}
      </span>
      <span className="text-xs" style={{ color: 'var(--muted)' }}>
        {[t(`mode_${leg.mode}`), airport, leg.flightNo, leg.fromPlace].filter(Boolean).join(' · ')} — {who}
      </span>
      {leg.transportHelp !== 'NONE' && (
        <span className="text-xs" style={{ color: leg.transportHelp === 'HANDLED' ? 'var(--ok)' : 'var(--brand)' }}>
          {t(`transport_${leg.transportHelp}`)}
          {leg.partnerLink && (
            <> · <a href={leg.partnerLink} target="_blank" rel="noopener noreferrer" className="underline">{t('partner_link')}</a></>
          )}
        </span>
      )}
    </div>
  )
}

function PersonCard({
  p, card, readOnly, lng, onSaveCitizenship, onSavePassport,
}: {
  p: GuestCardPerson
  card: GuestCardData
  readOnly: boolean
  lng: string
  onSaveCitizenship: (c: string | null) => Promise<void>
  onSavePassport: (dto: PassportInputDto) => Promise<boolean>
}) {
  const { t } = useTranslation('card')
  const docs = card.config.documents
  const [cit, setCit] = useState(p.citizenship ?? p.citizenshipSuggested ?? '')
  const [editPass, setEditPass] = useState(!p.passport)
  const [pass, setPass] = useState<PassportInputDto>({ number: '', issuingCountry: p.citizenship ?? '', expiresOn: '', nameAsInDoc: '', birthDate: '' })
  const [busy, setBusy] = useState(false)
  useEffect(() => { setCit(p.citizenship ?? p.citizenshipSuggested ?? '') }, [p.citizenship, p.citizenshipSuggested])
  useEffect(() => { setEditPass(!p.passport) }, [p.passport])
  const fields = docs?.fields ?? []
  const citDirty = cit !== (p.citizenship ?? '')

  return (
    <div className="rounded-[15px] px-4 py-3 flex flex-col gap-3" style={box}>
      <span className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
        {p.name}{p.child && p.age != null ? ` (${t('child_age', { age: p.age })})` : ''}
      </span>
      {card.config.diets.review && <DietLine p={p} withName={false} />}
      {card.config.diets.review && <span className="text-xs" style={{ color: 'var(--muted)' }}>{t('diet_change_hint')}</span>}

      {docs && (
        <div className="flex flex-col gap-1.5">
          <label className="text-xs font-semibold" style={{ color: 'var(--muted)' }} htmlFor={`cit-${p.participantId}`}>{t('citizenship')}</label>
          {readOnly ? (
            <span className="text-sm" style={{ color: 'var(--ink)' }}>{p.citizenship ? countryName(p.citizenship, lng) : '—'}</span>
          ) : (
            <div className="flex gap-2">
              <CountrySelect id={`cit-${p.participantId}`} value={cit} onChange={setCit} lng={lng} placeholder={t('citizenship_choose')} />
              {(citDirty || (!p.citizenship && cit)) && (
                <button
                  className="h-10 px-3 rounded-[10px] text-sm font-semibold shrink-0"
                  style={{ background: 'var(--brand)', color: '#fff' }}
                  disabled={busy || !cit}
                  onClick={async () => { setBusy(true); await onSaveCitizenship(cit || null); setBusy(false) }}
                >
                  {t('citizenship_confirm')}
                </button>
              )}
            </div>
          )}
          <span className="text-xs" style={{ color: 'var(--muted)' }}>{t('citizenship_hint')}</span>
        </div>
      )}

      {docs && p.citizenship === 'PL' && !p.needsPassport && (
        <span className="text-xs" style={{ color: 'var(--muted)' }}>{t('passport_not_needed')}</span>
      )}

      {docs && p.needsPassport && (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold" style={{ color: 'var(--muted)' }}>{t('passport')}</span>
          {pickCardText(docs.purpose, lng) && <p className="text-xs" style={{ color: 'var(--muted)' }}>{pickCardText(docs.purpose, lng)}</p>}
          {p.passport && !editPass && (
            <div className="flex flex-col gap-1 text-sm" style={{ color: 'var(--ink)' }}>
              <span>{t('passport_saved', { masked: p.passport.masked })}</span>
              {p.passport.expiresBeforeEvent && <span className="text-xs" style={{ color: 'var(--warn)' }}>{t('passport_expires_warn')}</span>}
              {!readOnly && (
                <button className="text-xs underline text-left" style={{ color: 'var(--brand)' }} onClick={() => setEditPass(true)}>{t('passport_replace')}</button>
              )}
            </div>
          )}
          {editPass && !readOnly && (
            <form
              className="flex flex-col gap-2"
              autoComplete="off"
              onSubmit={async (e) => {
                e.preventDefault()
                setBusy(true)
                const dto: PassportInputDto = { number: pass.number }
                if (fields.includes('issuingCountry') && pass.issuingCountry) dto.issuingCountry = pass.issuingCountry
                if (fields.includes('expiresOn') && pass.expiresOn) dto.expiresOn = pass.expiresOn
                if (fields.includes('nameAsInDoc') && pass.nameAsInDoc) dto.nameAsInDoc = pass.nameAsInDoc
                if (fields.includes('birthDate') && pass.birthDate) dto.birthDate = pass.birthDate
                const ok = await onSavePassport(dto)
                setBusy(false)
                if (ok) setPass({ number: '', issuingCountry: pass.issuingCountry, expiresOn: '', nameAsInDoc: '', birthDate: '' })
              }}
            >
              <input className={inputCls} style={inputStyle} placeholder={t('passport_number')} aria-label={t('passport_number')} value={pass.number} onChange={(e) => setPass({ ...pass, number: e.target.value })} required />
              {fields.includes('issuingCountry') && (
                <CountrySelect value={pass.issuingCountry ?? ''} onChange={(v) => setPass({ ...pass, issuingCountry: v })} lng={lng} placeholder={t('passport_country')} />
              )}
              {fields.includes('expiresOn') && (
                <label className="text-xs flex flex-col gap-1" style={{ color: 'var(--muted)' }}>
                  {t('passport_expires')}
                  <input type="date" className={inputCls} style={inputStyle} value={pass.expiresOn ?? ''} onChange={(e) => setPass({ ...pass, expiresOn: e.target.value })} />
                </label>
              )}
              {fields.includes('nameAsInDoc') && (
                <input className={inputCls} style={inputStyle} placeholder={t('passport_name')} aria-label={t('passport_name')} value={pass.nameAsInDoc ?? ''} onChange={(e) => setPass({ ...pass, nameAsInDoc: e.target.value })} />
              )}
              {fields.includes('birthDate') && (
                <label className="text-xs flex flex-col gap-1" style={{ color: 'var(--muted)' }}>
                  {t('passport_birth')}
                  <input type="date" className={inputCls} style={inputStyle} value={pass.birthDate ?? ''} onChange={(e) => setPass({ ...pass, birthDate: e.target.value })} />
                </label>
              )}
              <div className="flex gap-2">
                <button type="submit" disabled={busy || !pass.number.trim()} className="h-10 px-4 rounded-[10px] text-sm font-semibold" style={{ background: 'var(--brand)', color: '#fff' }}>
                  {busy ? t('saving') : t('save')}
                </button>
                {p.passport && (
                  <button type="button" className="h-10 px-4 rounded-[10px] text-sm" style={{ border: '1px solid var(--border)', color: 'var(--ink)' }} onClick={() => setEditPass(false)}>
                    {t('cancel')}
                  </button>
                )}
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  )
}

// ── edytor podróży ───────────────────────────────────────────────────────────────────────────

type Draft = CardLeg & { key: string; airportMode: 'list' | 'other'; date: string; time: string }

let draftSeq = 0
const toDraft = (l: CardLeg, codes: string[]): Draft => ({
  ...l,
  key: l.id ?? `n${++draftSeq}`,
  airportMode: l.airport && l.airport !== 'OTHER' && !codes.includes(l.airport) ? 'other' : 'list',
  date: l.localTime.slice(0, 10),
  time: l.localTime.slice(11, 16),
})

function TravelEditor({
  card, readOnly, lng, day, onSave, msg,
}: {
  card: GuestCardData
  readOnly: boolean
  lng: string
  day: (s: string) => string
  onSave: (legs: CardLeg[]) => Promise<boolean>
  msg: { kind: 'ok' | 'err'; text: string } | null
}) {
  const { t } = useTranslation('card')
  const travel = card.config.travel!
  const codes = travel.airports.map((a) => a.code)
  const [editing, setEditing] = useState(false)
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [busy, setBusy] = useState(false)
  const start = () => {
    setDrafts(card.legs.map((l) => toDraft(l, codes)))
    setEditing(true)
  }
  const add = (direction: TravelDirection) => {
    setDrafts((d) => [...d, toDraft({
      direction, mode: 'PLANE', airport: codes[0] ?? null, carrier: null, flightNo: null, fromPlace: null,
      localTime: '', participantIds: [], transportHelp: 'NONE', transportPersons: null, transportNeeds: null, note: null,
    }, codes)])
  }
  const upd = (key: string, patch: Partial<Draft>) => setDrafts((d) => d.map((x) => (x.key === key ? { ...x, ...patch } : x)))

  if (!editing) {
    return (
      <div className="flex flex-col gap-3">
        <LegsSummary card={card} lng={lng} day={day} />
        {!readOnly && (
          <button className="h-10 px-4 rounded-[12px] text-sm font-semibold self-start" style={{ background: 'var(--brand)', color: '#fff' }} onClick={start}>
            {t('edit_travel')}
          </button>
        )}
        <Msg msg={msg} />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3">
      {drafts.map((d) => {
        const allIds = card.people.map((p) => p.participantId)
        const selected = d.participantIds.length ? d.participantIds : allIds
        return (
          <div key={d.key} className="rounded-[15px] px-4 py-3 flex flex-col gap-2" style={box}>
            <div className="flex justify-between items-center">
              <span className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>{t(d.direction === 'ARRIVAL' ? 'arrival' : 'departure')}</span>
              <button className="text-xs underline" style={{ color: 'var(--err)' }} onClick={() => setDrafts((x) => x.filter((y) => y.key !== d.key))}>{t('remove')}</button>
            </div>
            <label className="text-xs flex flex-col gap-1" style={{ color: 'var(--muted)' }}>
              {t('mode')}
              <select className={inputCls} style={inputStyle} value={d.mode} onChange={(e) => upd(d.key, { mode: e.target.value as TravelMode })}>
                {(['PLANE', 'TRAIN', 'BUS', 'CAR', 'OTHER'] as TravelMode[]).map((m) => <option key={m} value={m}>{t(`mode_${m}`)}</option>)}
              </select>
            </label>
            {d.mode === 'PLANE' && (
              <>
                <label className="text-xs flex flex-col gap-1" style={{ color: 'var(--muted)' }}>
                  {t('airport')}
                  <select
                    className={inputCls}
                    style={inputStyle}
                    value={d.airportMode === 'other' ? '__other' : d.airport ?? ''}
                    onChange={(e) => (e.target.value === '__other' ? upd(d.key, { airportMode: 'other', airport: '' }) : upd(d.key, { airportMode: 'list', airport: e.target.value }))}
                  >
                    {travel.airports.map((a) => <option key={a.code} value={a.code}>{pickCardText(a.label, lng) || a.code}</option>)}
                    <option value="__other">{t('airport_other')}</option>
                  </select>
                </label>
                {d.airportMode === 'other' && (
                  <input className={inputCls} style={inputStyle} maxLength={3} placeholder={t('airport_code')} aria-label={t('airport_code')} value={d.airport ?? ''} onChange={(e) => upd(d.key, { airport: e.target.value.toUpperCase() })} />
                )}
                <input className={inputCls} style={inputStyle} placeholder={t('flight_no')} aria-label={t('flight_no')} value={d.flightNo ?? ''} onChange={(e) => upd(d.key, { flightNo: e.target.value })} />
              </>
            )}
            {d.mode !== 'PLANE' && (
              <input className={inputCls} style={inputStyle} placeholder={t('from_place')} aria-label={t('from_place')} value={d.fromPlace ?? ''} onChange={(e) => upd(d.key, { fromPlace: e.target.value })} />
            )}
            <div className="flex gap-2">
              <label className="text-xs flex flex-col gap-1 flex-1" style={{ color: 'var(--muted)' }}>
                {t('date')}
                <input type="date" className={inputCls} style={inputStyle} value={d.date} onChange={(e) => upd(d.key, { date: e.target.value })} />
              </label>
              <label className="text-xs flex flex-col gap-1 flex-1" style={{ color: 'var(--muted)' }}>
                {t('time')}
                <input type="time" className={inputCls} style={inputStyle} value={d.time} onChange={(e) => upd(d.key, { time: e.target.value })} />
              </label>
            </div>
            {card.people.length > 1 && (
              <fieldset className="flex flex-col gap-1">
                <legend className="text-xs" style={{ color: 'var(--muted)' }}>{t('who')}</legend>
                {card.people.map((p) => (
                  <label key={p.participantId} className="text-sm flex items-center gap-2" style={{ color: 'var(--ink)' }}>
                    <input
                      type="checkbox"
                      checked={selected.includes(p.participantId)}
                      onChange={(e) => {
                        const next = e.target.checked ? [...new Set([...selected, p.participantId])] : selected.filter((x) => x !== p.participantId)
                        upd(d.key, { participantIds: next.length === allIds.length ? [] : next })
                      }}
                    />
                    {p.name}
                  </label>
                ))}
              </fieldset>
            )}
            {travel.transportHelp && (
              <div className="flex flex-col gap-1.5">
                <label className="text-sm flex items-center gap-2" style={{ color: 'var(--ink)' }}>
                  <input type="checkbox" checked={d.transportHelp !== 'NONE'} onChange={(e) => upd(d.key, { transportHelp: e.target.checked ? 'REQUESTED' : 'NONE' })} />
                  {t('transport_help')}
                </label>
                {d.transportHelp !== 'NONE' && (
                  <div className="grid grid-cols-2 gap-2">
                    {([
                      ['transport_persons', d.transportPersons ?? selected.length, (v: number) => upd(d.key, { transportPersons: v })],
                      ['child_seats', d.transportNeeds?.childSeats ?? 0, (v: number) => upd(d.key, { transportNeeds: { ...d.transportNeeds, childSeats: v } })],
                      ['boosters', d.transportNeeds?.boosters ?? 0, (v: number) => upd(d.key, { transportNeeds: { ...d.transportNeeds, boosters: v } })],
                      ['big_luggage', d.transportNeeds?.bigLuggage ?? 0, (v: number) => upd(d.key, { transportNeeds: { ...d.transportNeeds, bigLuggage: v } })],
                    ] as Array<[string, number, (v: number) => void]>).map(([k, v, set]) => (
                      <label key={k} className="text-xs flex flex-col gap-1" style={{ color: 'var(--muted)' }}>
                        {t(k)}
                        <input type="number" min={0} max={30} className={inputCls} style={inputStyle} value={v} onChange={(e) => set(Math.max(0, Math.min(30, parseInt(e.target.value) || 0)))} />
                      </label>
                    ))}
                    <label className="text-sm flex items-center gap-2 col-span-2" style={{ color: 'var(--ink)' }}>
                      <input type="checkbox" checked={!!d.transportNeeds?.wheelchair} onChange={(e) => upd(d.key, { transportNeeds: { ...d.transportNeeds, wheelchair: e.target.checked } })} />
                      {t('wheelchair')}
                    </label>
                    <span className="text-xs col-span-2" style={{ color: 'var(--muted)' }}>{t('transport_help_hint')}</span>
                  </div>
                )}
              </div>
            )}
            <input className={inputCls} style={inputStyle} placeholder={t('note')} aria-label={t('note')} value={d.note ?? ''} onChange={(e) => upd(d.key, { note: e.target.value })} />
          </div>
        )
      })}
      <div className="flex gap-2 flex-wrap">
        <button className="h-9 px-3 rounded-[10px] text-sm" style={{ border: '1px solid var(--border)', color: 'var(--ink)' }} onClick={() => add('ARRIVAL')}>{t('add_arrival')}</button>
        <button className="h-9 px-3 rounded-[10px] text-sm" style={{ border: '1px solid var(--border)', color: 'var(--ink)' }} onClick={() => add('DEPARTURE')}>{t('add_departure')}</button>
      </div>
      <Msg msg={msg} />
      <div className="flex gap-2">
        <button
          className="h-10 px-4 rounded-[12px] text-sm font-semibold"
          style={{ background: 'var(--brand)', color: '#fff' }}
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            const legs: CardLeg[] = drafts.map((d) => ({
              ...(d.id ? { id: d.id } : {}),
              direction: d.direction,
              mode: d.mode,
              airport: d.mode === 'PLANE' ? (d.airport || null) : null,
              carrier: null,
              flightNo: d.mode === 'PLANE' ? (d.flightNo?.trim() || null) : null,
              fromPlace: d.mode !== 'PLANE' ? (d.fromPlace?.trim() || null) : null,
              localTime: `${d.date}T${d.time}`,
              participantIds: d.participantIds,
              transportHelp: d.transportHelp,
              transportPersons: d.transportHelp !== 'NONE' ? d.transportPersons ?? (d.participantIds.length || card.people.length) : null,
              transportNeeds: d.transportHelp !== 'NONE' ? d.transportNeeds : null,
              note: d.note?.trim() || null,
            }))
            const ok = await onSave(legs)
            setBusy(false)
            if (ok) setEditing(false)
          }}
        >
          {busy ? t('saving') : t('save')}
        </button>
        <button className="h-10 px-4 rounded-[12px] text-sm" style={{ border: '1px solid var(--border)', color: 'var(--ink)' }} onClick={() => setEditing(false)}>{t('cancel')}</button>
      </div>
    </div>
  )
}
