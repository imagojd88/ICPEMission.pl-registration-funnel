import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Users } from 'lucide-react'
import { SPOTS_AVAILABLE_CODE, SPOT_ENTRY_MAX_PEOPLE, cleanSpotJoin, emptyLegalLinks, pickLegalUrl, type LegalLinks } from '@icpe/shared'
import { Input } from '../ui/Input'
import { countryOptions } from '../../lib/countries'
import { getLegalLinks } from '../../lib/legalLinks'
import { joinSpotWaitlist, leaveSpotWaitlist, type SpotEntryView } from '../../lib/api'

/**
 * „Lista oczekujących (komplet miejsc)” — twardy limit miejsc eventu. Trzy elementy lejka:
 *  - `SpotWaitlistForm`   — zapis na listę zamiast formularza rejestracji (bez pokoju i bez płatności),
 *  - `EventFullDialog`    — okno po odmowie 409 `EVENT_FULL` („zostały 3 miejsca, a zgłaszasz 5”),
 *  - `SpotEntryStatus`    — strona osobistego linku z maila (`?wl=`): stan wpisu i wypisanie się.
 * To NIE jest lista zainteresowanych przed otwarciem zapisów (`RegistrationCountdown`).
 */

export interface SpotPrefill {
  firstName?: string
  lastName?: string
  email?: string
  phone?: string
  countryCode?: string
  adults?: number
  children?: number
}

const card = { border: '1px solid var(--border)', background: 'var(--surface)' } as const

function Stepper({ id, label, value, min, onChange }: { id: string; label: string; value: number; min: number; onChange: (n: number) => void }) {
  const btn = 'flex items-center justify-center rounded-[10px] text-lg font-semibold'
  const style = { width: 44, height: 44, border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--ink)', cursor: 'pointer' } as const
  return (
    <div className="flex flex-col gap-1.5">
      <span id={`${id}-label`} className="text-sm font-medium" style={{ color: 'var(--ink)' }}>{label}</span>
      <div className="flex items-center gap-2" role="group" aria-labelledby={`${id}-label`}>
        <button type="button" className={btn} style={{ ...style, opacity: value <= min ? 0.45 : 1 }} disabled={value <= min} onClick={() => onChange(Math.max(min, value - 1))} aria-label={`${label} −`}>−</button>
        <span id={id} className="text-base font-semibold tabular-nums text-center" style={{ minWidth: 28, color: 'var(--ink)' }} aria-live="polite">{value}</span>
        <button type="button" className={btn} style={style} onClick={() => onChange(Math.min(SPOT_ENTRY_MAX_PEOPLE, value + 1))} aria-label={`${label} +`}>+</button>
      </div>
    </div>
  )
}

export function SpotWaitlistForm({
  instanceId,
  prefill,
  group,
  backLabel,
  onBack,
  onRegisterNow,
}: {
  instanceId: string
  prefill?: SpotPrefill
  /** zgłoszenie większe niż liczba wolnych miejsc: ile jest wolnych i ile osób ma grupa (inny wstęp) */
  group?: { available: number; requested: number } | null
  /** powrót: do formularza rejestracji (gość przyszedł z okna „za mało miejsc”) albo na stronę wydarzenia */
  onBack?: () => void
  /** etykieta przycisku powrotu; domyślnie „Wróć do formularza” */
  backLabel?: string
  /** serwer odpowiedział, że są wolne miejsca — przejście do zwykłej rejestracji */
  onRegisterNow?: () => void
}) {
  const { t, i18n } = useTranslation()
  const lng = (i18n.language || 'pl').slice(0, 2)
  const countries = countryOptions(lng)
  const [firstName, setFirstName] = useState(prefill?.firstName ?? '')
  const [lastName, setLastName] = useState(prefill?.lastName ?? '')
  const [email, setEmail] = useState(prefill?.email ?? '')
  const [phone, setPhone] = useState(prefill?.phone ?? '')
  const [countryCode, setCountryCode] = useState(prefill?.countryCode ?? '')
  const [adults, setAdults] = useState(Math.max(1, prefill?.adults ?? 1))
  const [children, setChildren] = useState(Math.max(0, prefill?.children ?? 0))
  const [note, setNote] = useState('')
  const [consent, setConsent] = useState(false)
  const [state, setState] = useState<'idle' | 'sending' | 'done'>('idle')
  const [error, setError] = useState<string | null>(null)
  const [available, setAvailable] = useState<number | null>(null)
  const [legal, setLegal] = useState<LegalLinks>(emptyLegalLinks())
  useEffect(() => {
    let alive = true
    void getLegalLinks().then((l) => { if (alive) setLegal(l) })
    return () => { alive = false }
  }, [])
  const privacyUrl = pickLegalUrl(legal, 'privacy', i18n.language)

  const submit = async () => {
    if (state === 'sending') return
    setError(null)
    setAvailable(null)
    const payload = { instanceId, firstName, lastName, email, countryCode, adults, children, phone, note, locale: lng, consent }
    const check = cleanSpotJoin(payload)
    if (!check.ok) {
      setError(t(`spotwl.err_${check.error}`))
      return
    }
    setState('sending')
    try {
      await joinSpotWaitlist({ ...payload, firstName: check.data.firstName, lastName: check.data.lastName, email: check.data.email, countryCode: check.data.countryCode ?? '' })
      setState('done')
      window.scrollTo(0, 0)
    } catch (e) {
      setState('idle')
      const err = e as { code?: string; available?: number }
      if (err?.code === SPOTS_AVAILABLE_CODE) setAvailable(typeof err.available === 'number' ? err.available : 1)
      else setError(t('spotwl.err_generic'))
    }
  }

  if (state === 'done') {
    return (
      <div className="flex flex-col gap-4 px-[22px] py-6" data-testid="spotwl-done">
        <div className="flex items-center justify-center mx-auto rounded-full" style={{ width: 56, height: 56, background: 'var(--brand-soft)', color: 'var(--brand)' }}>
          <Users size={26} />
        </div>
        <h2 className="font-serif text-center" role="status" style={{ fontSize: 24, fontWeight: 500, color: 'var(--ink)' }}>{t('spotwl.done_title')}</h2>
        <p className="text-sm text-center leading-relaxed" style={{ color: 'var(--muted)' }}>{t('spotwl.done_desc', { email: email.trim() })}</p>
      </div>
    )
  }

  return (
    <form
      className="flex flex-col gap-4 px-[22px] py-5"
      data-testid="spotwl-form"
      noValidate
      onSubmit={(e) => { e.preventDefault(); void submit() }}
    >
      <div className="flex justify-center">
        <span className="text-sm font-semibold px-3 py-1.5" style={{ background: 'var(--warn-soft)', color: 'var(--warn)', borderRadius: 99 }}>
          {group ? t('spotwl.too_many_title') : t('spotwl.badge_full')}
        </span>
      </div>
      <div className="flex flex-col gap-2">
        <h2 className="text-base font-semibold" style={{ color: 'var(--ink)' }}>{t('spotwl.title')}</h2>
        <p className="text-sm leading-relaxed" style={{ color: 'var(--muted)' }}>
          {group ? t('spotwl.intro_group', { available: group.available, requested: group.requested }) : t('spotwl.intro')}
        </p>
        <p className="text-xs leading-relaxed rounded-[12px] px-3 py-2" style={{ color: 'var(--muted)', background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
          {t('spotwl.no_payment')}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Input id="spotwl-first" label={t('applicant.firstName')} value={firstName} onChange={(e) => setFirstName(e.target.value)} autoComplete="given-name" />
        <Input id="spotwl-last" label={t('applicant.lastName')} value={lastName} onChange={(e) => setLastName(e.target.value)} autoComplete="family-name" />
      </div>
      <Input id="spotwl-email" label={t('applicant.email')} type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />

      <div className="flex flex-col gap-1.5 w-full">
        <label htmlFor="spotwl-country" className="text-sm font-medium text-[var(--ink)]">{t('applicant.country')}</label>
        <select
          id="spotwl-country"
          value={countryCode}
          onChange={(e) => setCountryCode(e.target.value)}
          autoComplete="country"
          className="w-full rounded-[12px] border border-[var(--border)] bg-[var(--surface-2)] px-3 py-[13px] text-sm focus:outline-none focus:border-[var(--brand)] focus:ring-2 focus:ring-[var(--ring)]"
          style={{ color: countryCode ? 'var(--ink)' : 'var(--faint)' }}
        >
          <option value="" disabled>{t('applicant.country_choose')}</option>
          {countries.common.map((c) => <option key={c.code} value={c.code} style={{ color: 'var(--ink)' }}>{c.name}</option>)}
          <option disabled>──────────</option>
          {countries.rest.map((c) => <option key={c.code} value={c.code} style={{ color: 'var(--ink)' }}>{c.name}</option>)}
        </select>
      </div>

      <div className="grid grid-cols-2 gap-3 rounded-[14px] p-3" style={card}>
        <Stepper id="spotwl-adults" label={t('spotwl.adults')} value={adults} min={1} onChange={setAdults} />
        <Stepper id="spotwl-children" label={t('spotwl.children')} value={children} min={0} onChange={setChildren} />
      </div>

      <Input id="spotwl-phone" label={t('spotwl.phone_optional')} type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" />
      <div className="flex flex-col gap-1.5 w-full">
        <label htmlFor="spotwl-note" className="text-sm font-medium text-[var(--ink)]">{t('spotwl.note')}</label>
        <textarea
          id="spotwl-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          rows={2}
          maxLength={1000}
          placeholder={t('spotwl.note_ph')}
          className="w-full rounded-[12px] border border-[var(--border)] bg-[var(--surface-2)] px-3 py-[11px] text-sm text-[var(--ink)] placeholder:text-[var(--faint)] focus:outline-none focus:border-[var(--brand)] focus:ring-2 focus:ring-[var(--ring)]"
        />
      </div>

      <label className="flex items-start gap-3 cursor-pointer">
        <input type="checkbox" className="mt-1 w-4 h-4 accent-[var(--brand)] shrink-0" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
        <span className="text-sm leading-relaxed" style={{ color: 'var(--muted)' }}>
          {t('spotwl.consent')}{' '}
          {privacyUrl ? (
            <a href={privacyUrl} target="_blank" rel="noopener noreferrer" className="underline" style={{ color: 'var(--brand)' }} onClick={(e) => e.stopPropagation()}>
              {t('options.rodo_link')}
            </a>
          ) : null}
        </span>
      </label>

      {error && <p className="text-sm font-medium" role="alert" style={{ color: 'var(--err)' }}>{error}</p>}
      {available !== null && (
        <div className="flex flex-col gap-2 rounded-[12px] px-3 py-3" role="status" style={{ background: 'var(--brand-soft)', border: '1px solid var(--brand)' }}>
          <p className="text-sm" style={{ color: 'var(--ink)' }}>{t('spotwl.spots_available', { available })}</p>
          {onRegisterNow && (
            <button type="button" onClick={onRegisterNow} className="w-full text-white text-sm font-semibold rounded-[12px] py-2.5" style={{ background: 'var(--accent)', border: 'none', cursor: 'pointer' }}>
              {t('spotwl.register_now')}
            </button>
          )}
        </div>
      )}

      <button
        type="submit"
        disabled={state === 'sending'}
        className="w-full text-white text-sm font-semibold rounded-[14px] py-3.5 transition-all duration-150 active:scale-[0.99]"
        style={{ background: 'var(--accent)', border: 'none', cursor: state === 'sending' ? 'wait' : 'pointer', opacity: state === 'sending' ? 0.7 : 1 }}
      >
        {state === 'sending' ? t('spotwl.sending') : t('spotwl.submit')}
      </button>
      {onBack && (
        <button type="button" onClick={onBack} className="w-full text-sm font-medium rounded-[14px] py-3" style={{ background: 'transparent', color: 'var(--muted)', border: '1px solid var(--border)', cursor: 'pointer' }}>
          {backLabel ?? t('spotwl.back_to_form')}
        </button>
      )}
    </form>
  )
}

/**
 * Okno po odmowie limitu miejsc. `available` > 0 → „Wolne miejsca: 3, a zgłaszasz 5 os.” i dwie drogi
 * (zmniejszyć liczbę osób / zapisać całą grupę na listę); `available` = 0 → komplet i zapis na listę.
 * Dane wpisane w formularzu zostają nietknięte.
 */
export function EventFullDialog({
  available,
  requested,
  onReduce,
  onJoin,
  onClose,
}: {
  available: number
  requested: number
  onReduce: () => void
  onJoin: () => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const firstRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    firstRef.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  const partial = available > 0
  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center p-4" style={{ background: 'rgba(0,0,0,0.45)' }} onClick={onClose}>
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="event-full-title"
        aria-describedby="event-full-desc"
        data-testid="event-full-dialog"
        className="w-full rounded-[18px] p-5 flex flex-col gap-3"
        style={{ maxWidth: 420, background: 'var(--surface)', border: '1px solid var(--border)', boxShadow: '0 12px 40px rgba(0,0,0,0.25)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3">
          <span className="flex items-center justify-center rounded-full shrink-0" style={{ width: 40, height: 40, background: 'var(--warn-soft)', color: 'var(--warn)' }}>
            <Users size={20} />
          </span>
          <h3 id="event-full-title" className="text-base font-semibold" style={{ color: 'var(--ink)' }}>
            {partial ? t('spotwl.too_many_title') : t('spotwl.full_title')}
          </h3>
        </div>
        <p id="event-full-desc" className="text-sm leading-relaxed" style={{ color: 'var(--ink)' }}>
          {partial ? t('spotwl.too_many_desc', { available, requested }) : t('spotwl.full_desc')}
        </p>
        <div className="flex flex-col gap-2 pt-1">
          {partial && (
            <button ref={firstRef} type="button" onClick={onReduce} className="w-full text-white text-sm font-semibold rounded-[14px] py-3" style={{ background: 'var(--accent)', border: 'none', cursor: 'pointer' }}>
              {t('spotwl.reduce')}
            </button>
          )}
          <button
            ref={partial ? undefined : firstRef}
            type="button"
            onClick={onJoin}
            className="w-full text-sm font-semibold rounded-[14px] py-3"
            style={partial
              ? { background: 'transparent', color: 'var(--ink)', border: '1px solid var(--border)', cursor: 'pointer' }
              : { background: 'var(--accent)', color: '#fff', border: 'none', cursor: 'pointer' }}
          >
            {partial ? t('spotwl.join_group') : t('spotwl.submit')}
          </button>
          {!partial && (
            <button type="button" onClick={onClose} className="w-full text-sm font-medium rounded-[14px] py-3" style={{ background: 'transparent', color: 'var(--muted)', border: '1px solid var(--border)', cursor: 'pointer' }}>
              {t('spotwl.back_to_form')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}

/** Strona osobistego linku (`?wl=`), gdy wpis NIE ma ważnego zaproszenia: stan + wypisanie się z listy. */
export function SpotEntryStatus({
  token,
  entry,
  notFound,
  askLeave,
  onChanged,
  priority,
  priorityMissed,
  onRegister,
}: {
  token: string
  entry: SpotEntryView | null
  notFound: boolean
  /** link „wypisz się” z maila (`&leave=1`) — od razu pytanie o potwierdzenie */
  askLeave: boolean
  onChanged: (state: SpotEntryView['state']) => void
  /** trwa okno pierwszeństwa listy: wolne miejsca (bez rezerwacji) i termin — przycisk „Zarejestruj się” */
  priority?: { free: number; until: string } | null
  /** gość przyszedł z maila „zwolniły się miejsca”, ale miejsc już nie ma */
  priorityMissed?: boolean
  onRegister?: () => void
}) {
  const { t, i18n } = useTranslation()
  const [confirming, setConfirming] = useState(askLeave)
  const [busy, setBusy] = useState(false)
  const [left, setLeft] = useState(false)
  const [failed, setFailed] = useState(false)

  const leave = async () => {
    setBusy(true)
    setFailed(false)
    try {
      const r = await leaveSpotWaitlist(token)
      if (r.state === 'left') setLeft(true)
      onChanged(r.state)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
      setConfirming(false)
    }
  }

  const state = entry?.state
  const canLeave = !left && (state === 'waiting' || state === 'expired' || state === 'invited')
  const text = left
    ? t('spotwl.left_done')
    : notFound || !entry
      ? t('spotwl.status_notfound')
      : state === 'waiting' || state === 'invited'
        ? t('spotwl.status_waiting', { people: entry.people })
        : state === 'expired'
          ? t('spotwl.status_expired')
          : state === 'registered'
            ? t('spotwl.status_registered')
            : t('spotwl.status_left')

  return (
    <div className="flex flex-col gap-4 px-[22px] py-6" data-testid="spotwl-status">
      <h2 className="text-base font-semibold" style={{ color: 'var(--ink)' }}>{t('spotwl.title')}</h2>
      <p className="text-sm leading-relaxed rounded-[14px] px-4 py-3" role="status" style={{ ...card, color: 'var(--ink)' }}>{text}</p>
      {!left && priority && onRegister && (
        <div className="flex flex-col gap-3 rounded-[14px] p-4" data-testid="spotwl-priority" style={{ background: 'var(--brand-soft)', border: '1px solid var(--brand)' }}>
          <p className="text-sm leading-relaxed" style={{ color: 'var(--ink)' }}>
            {t('spotwl.priority_info', {
              free: priority.free,
              date: new Date(priority.until).toLocaleString(i18n.language, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
            })}
          </p>
          <button type="button" onClick={onRegister} className="w-full text-white text-sm font-semibold rounded-[14px] py-3" style={{ background: 'var(--accent)', border: 'none', cursor: 'pointer' }}>
            {t('spotwl.priority_register')}
          </button>
        </div>
      )}
      {!left && !priority && priorityMissed && (
        <p className="text-sm leading-relaxed rounded-[14px] px-4 py-3" role="status" data-testid="spotwl-priority-missed" style={{ ...card, color: 'var(--ink)' }}>{t('spotwl.priority_missed')}</p>
      )}
      {failed && <p className="text-sm font-medium" role="alert" style={{ color: 'var(--err)' }}>{t('spotwl.err_generic')}</p>}
      {canLeave && !confirming && (
        <button type="button" onClick={() => setConfirming(true)} className="w-full text-sm font-medium rounded-[14px] py-3" style={{ background: 'transparent', color: 'var(--muted)', border: '1px solid var(--border)', cursor: 'pointer' }}>
          {t('spotwl.leave')}
        </button>
      )}
      {canLeave && confirming && (
        <div className="flex flex-col gap-2 rounded-[14px] p-4" style={{ background: 'var(--warn-soft)', border: '1px solid var(--warn)' }}>
          <p className="text-sm font-medium" style={{ color: 'var(--ink)' }}>{t('spotwl.leave_confirm')}</p>
          <button type="button" disabled={busy} onClick={() => { void leave() }} className="w-full text-white text-sm font-semibold rounded-[12px] py-3" style={{ background: 'var(--accent)', border: 'none', cursor: busy ? 'wait' : 'pointer', opacity: busy ? 0.7 : 1 }}>
            {t('spotwl.leave_yes')}
          </button>
          <button type="button" disabled={busy} onClick={() => setConfirming(false)} className="w-full text-sm font-medium rounded-[12px] py-3" style={{ background: 'var(--surface)', color: 'var(--ink)', border: '1px solid var(--border)', cursor: 'pointer' }}>
            {t('spotwl.leave_no')}
          </button>
        </div>
      )}
    </div>
  )
}
