import { useMemo, useState } from 'react'
import type { RegistrationDto } from '@icpe/shared'
import { spotWaitlistCsv, unpaidHolders } from '@icpe/shared'
import Badge from '@/components/ui/Badge'
import Button from '@/components/ui/Button'
import ConfirmDialog from '@/components/admin/ConfirmDialog'
import { countryName, countryOptions } from '@/lib/countries'
import { copyText, downloadCsv, registrationsCsvFilename } from '@/lib/registrationsExport'
import {
  addSpotWaitlistEntry, endSpotPriority, inviteSpotEntry, removeSpotEntry, revokeSpotEntry, startSpotPriority,
  type SpotWaitlistAdmin, type SpotWaitlistAdminEntry,
} from '@/lib/api'

/**
 * „Lista oczekujących (komplet miejsc)” — panel przy evencie z TWARDYM limitem miejsc.
 * Kolejność zgłoszeń, liczba osób, kraj, kontakt, uwaga; „Zaproś do rejestracji” (mail z osobistym linkiem +
 * rezerwacja miejsc na czas ważności), cofnięcie zaproszenia, usunięcie, eksport CSV, ręczne dopisanie osoby.
 * Niżej: zgłoszenia, które trzymają miejsce bez żadnej wpłaty (system ich nie wygasza — zwalnia je anulowanie).
 *
 * To NIE jest „Lista zainteresowanych przed otwarciem” (e-maile spod licznika — w „Edytuj event”)
 * ani „Lista rezerwowa” (status zgłoszenia).
 */

const fmt = (iso?: string | Date | null) =>
  iso ? new Date(iso).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—'

const paidOf = (r: RegistrationDto) => (typeof r.paidAmount === 'number' ? r.paidAmount : r.paymentStatus === 'PAID' ? r.totalPrice ?? 0 : 0)

function stateBadge(e: SpotWaitlistAdminEntry) {
  switch (e.state) {
    case 'invited': return <Badge variant="ok">Zaproszony · miejsca zarezerwowane do {fmt(e.inviteExpiresAt)}</Badge>
    case 'expired': return <Badge variant="warn">Zaproszenie wygasło {fmt(e.inviteExpiresAt)}</Badge>
    case 'registered': return <Badge variant="ok">Zarejestrowany</Badge>
    case 'left': return <Badge variant="muted">Wypisał się sam</Badge>
    case 'removed': return <Badge variant="muted">Usunięty przez organizatora</Badge>
    default: return <Badge variant="muted">Czeka</Badge>
  }
}

const mailNote = (status?: string | null) =>
  status === 'FAILED' ? 'mail NIE został wysłany (błąd dostawcy)' : status === 'LOGGED' ? 'mail NIE wyszedł (brak skonfigurowanej poczty)' : null

type Ask =
  | { kind: 'invite'; entry: SpotWaitlistAdminEntry; warning?: string; overBy?: number }
  | { kind: 'revoke'; entry: SpotWaitlistAdminEntry }
  | { kind: 'remove'; entry: SpotWaitlistAdminEntry }
  | { kind: 'priority-start' }
  | { kind: 'priority-end' }
  | null

export default function SpotWaitlistPanel({
  instanceId,
  eventTitle,
  data,
  loadError,
  regs,
  onReload,
  onOpen,
}: {
  instanceId: string
  eventTitle: string
  /** odpowiedź `GET /admin/instances/:id/spot-waitlist` (ładuje ekran „Zgłoszenia”, żeby licznik był widoczny także przy zwiniętym panelu) */
  data: SpotWaitlistAdmin | null
  loadError?: string | null
  regs: RegistrationDto[]
  onReload: () => void
  onOpen: (r: RegistrationDto) => void
}) {
  const [ask, setAsk] = useState<Ask>(null)
  const [busy, setBusy] = useState(false)
  const [dialogError, setDialogError] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn'; text: string; link?: string } | null>(null)
  const [showDone, setShowDone] = useState(false)
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState<string | null>(null)
  const [form, setForm] = useState({ firstName: '', lastName: '', email: '', phone: '', countryCode: 'PL', adults: '1', children: '0', note: '', locale: 'pl' })
  const [minDays, setMinDays] = useState(0)
  const countries = useMemo(() => countryOptions('pl'), [])

  const entries = data?.entries ?? []
  const active = entries.filter((e) => e.state === 'waiting' || e.state === 'expired' || e.state === 'invited')
  const done = entries.filter((e) => !(e.state === 'waiting' || e.state === 'expired' || e.state === 'invited'))
  const rows = showDone ? [...active, ...done] : active

  const holders = useMemo(
    () => unpaidHolders(regs.map((r) => ({ reg: r, status: r.status, createdAt: r.createdAt, paid: paidOf(r), total: r.totalPrice, people: r.participants.length })), Date.now(), minDays),
    [regs, minDays],
  )
  const holdersPeople = holders.reduce((s, h) => s + h.people, 0)

  async function run(fn: () => Promise<void>) {
    setBusy(true)
    setDialogError(null)
    try {
      await fn()
    } catch (e: unknown) {
      setDialogError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const doInvite = (entry: SpotWaitlistAdminEntry, force: boolean) => run(async () => {
    const res = await inviteSpotEntry(entry.id, force)
    if (!res.ok && res.needsConfirm) {
      // Nic nie zmieniono: rezerwacja przekroczyłaby limit — admin decyduje świadomie.
      setAsk({ kind: 'invite', entry, warning: res.warning, overBy: res.overBy })
      return
    }
    const bad = mailNote(res.mail)
    setAsk(null)
    setNotice({
      tone: bad ? 'warn' : 'ok',
      text: `Zaproszono: ${entry.firstName} ${entry.lastName} (${entry.people} os.). Miejsca zarezerwowane do ${fmt(res.inviteExpiresAt)}.${bad ? ` UWAGA: ${bad} — przekaż gościowi link ręcznie.` : ' Mail z osobistym linkiem został wysłany.'}`,
      link: bad ? res.link : undefined,
    })
    onReload()
  })

  const doRevoke = (entry: SpotWaitlistAdminEntry) => run(async () => {
    await revokeSpotEntry(entry.id)
    setAsk(null)
    setNotice({ tone: 'ok', text: `Cofnięto zaproszenie: ${entry.firstName} ${entry.lastName}. Rezerwacja zniknęła, wpis wrócił na listę. Gość nie dostał maila.` })
    onReload()
  })

  const doRemove = (entry: SpotWaitlistAdminEntry) => run(async () => {
    await removeSpotEntry(entry.id)
    setAsk(null)
    setNotice({ tone: 'ok', text: `Usunięto z listy: ${entry.firstName} ${entry.lastName}. Gość nie dostał maila.` })
    onReload()
  })

  // Okno pierwszeństwa listy: ręczne uruchomienie („Powiadom listę teraz”) i wcześniejsze zakończenie.
  const doPriorityStart = () => run(async () => {
    const res = await startSpotPriority(instanceId)
    setAsk(null)
    setNotice({ tone: 'ok', text: `Lista powiadomiona: mail „zwolniły się miejsca” idzie do ${res.notified} os. Pierwszeństwo listy trwa do ${fmt(res.until)} — do tego czasu publiczny zapis widzi komplet.` })
    onReload()
  })

  const doPriorityEnd = () => run(async () => {
    const res = await endSpotPriority(instanceId)
    setAsk(null)
    setNotice({ tone: 'ok', text: res.ended ? 'Okno pierwszeństwa zakończone — wolne miejsca są od razu dostępne w publicznym zapisie. Nikt nie dostał maila.' : 'Okno pierwszeństwa już nie trwało — nic się nie zmieniło.' })
    onReload()
  })

  async function submitAdd() {
    setAddError(null)
    setBusy(true)
    try {
      await addSpotWaitlistEntry(instanceId, {
        firstName: form.firstName, lastName: form.lastName, email: form.email, phone: form.phone, countryCode: form.countryCode,
        adults: parseInt(form.adults) || 0, children: parseInt(form.children) || 0, note: form.note, locale: form.locale,
      })
      setAdding(false)
      setForm({ firstName: '', lastName: '', email: '', phone: '', countryCode: 'PL', adults: '1', children: '0', note: '', locale: 'pl' })
      setNotice({ tone: 'ok', text: 'Dopisano osobę do listy oczekujących. Mail nie został wysłany — użyj „Zaproś do rejestracji”, gdy chcesz dać jej miejsce.' })
      onReload()
    } catch (e: unknown) {
      setAddError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const inputCls = 'rounded-[10px] border px-3 py-2 text-sm'
  const inputStyle = { borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)' } as const
  const cap = data?.capacity
  const pr = data?.priority
  const waitingNow = data?.counts.waiting ?? 0
  const freeNow = cap?.free ?? 0

  return (
    <section className="rounded-[16px] border p-4 flex flex-col gap-3" data-testid="spot-waitlist-panel" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
      <div className="flex items-start gap-3 flex-wrap">
        <div className="flex flex-col gap-1 flex-1" style={{ minWidth: 260 }}>
          <h3 className="text-base font-semibold" style={{ color: 'var(--ink)' }}>Lista oczekujących (komplet miejsc)</h3>
          <p className="text-xs" style={{ color: 'var(--muted)' }}>
            Osoby, które zapisały się, gdy zabrakło miejsc. {pr?.enabled
              ? `Gdy zwolni się miejsce, system sam wysyła mail do wszystkich czekających (bez rezerwacji — kto pierwszy, ten lepszy), a przez ${pr.hours} godz. miejsce nie jest dostępne publicznie. `
              : 'Zwolnione miejsce jest od razu dostępne publicznie — automatyczne powiadamianie listy jest wyłączone („Edytuj event”). '}
            „Zaproś do rejestracji” to zaproszenie imienne: rezerwuje tyle miejsc, ile osób ma wpis{data ? `, na ${data.inviteHours} godz.` : '.'} To inna lista niż
            „Lista zainteresowanych przed otwarciem” (w „Edytuj event”) i niż status „Lista rezerwowa”.
          </p>
        </div>
        <div className="flex gap-2 flex-wrap">
          <Button size="sm" variant="outline" onClick={() => { setAdding((v) => !v); setAddError(null) }} disabled={!data?.hardCapacity}>{adding ? 'Zamknij formularz' : 'Dopisz osobę'}</Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!entries.length}
            onClick={() => downloadCsv(registrationsCsvFilename(eventTitle, new Date(), 'lista-oczekujacych'), `\uFEFF${spotWaitlistCsv(entries, Date.now())}\r\n`)}
          >
            Eksport CSV
          </Button>
        </div>
      </div>

      {loadError && <p className="text-sm" role="alert" style={{ color: 'var(--err)' }}>Nie udało się wczytać listy: {loadError}</p>}

      {cap && (
        <div className="flex items-center gap-2 flex-wrap text-sm" data-testid="capacity-label">
          <Badge variant={cap.over > 0 ? 'err' : cap.full ? 'warn' : 'ok'}>{cap.label}</Badge>
          {data && (
            <span style={{ color: 'var(--muted)' }}>
              na liście: <strong style={{ color: 'var(--ink)' }}>{data.counts.waiting}</strong> ({data.counts.waitingPeople} os.) · z ważnym zaproszeniem: <strong style={{ color: 'var(--ink)' }}>{data.counts.invited}</strong>
            </span>
          )}
        </div>
      )}

      {pr?.active && (
        <div className="px-4 py-3 rounded-[12px] text-sm flex items-center gap-3 flex-wrap" role="status" data-testid="priority-window" style={{ background: 'var(--brand-soft)', color: 'var(--ink)', border: '1px solid var(--brand)' }}>
          <span className="flex-1" style={{ minWidth: 240 }}>
            <strong>{pr.label}.</strong> Do tego czasu wolne miejsca są tylko dla osób z listy (wchodzą swoim osobistym linkiem; decyduje kolejność
            rejestracji), a publiczny zapis, strona eventu i ekran na żywo pokazują komplet. Potem pozostałe miejsca staną się publiczne same.
          </span>
          <Button size="sm" variant="outline" onClick={() => { setDialogError(null); setAsk({ kind: 'priority-end' }) }}>Zakończ okno teraz (udostępnij miejsca publicznie)</Button>
        </div>
      )}
      {pr && !pr.active && data?.hardCapacity && waitingNow > 0 && freeNow > 0 && (
        <div className="px-4 py-3 rounded-[12px] text-sm flex items-center gap-3 flex-wrap" role="status" data-testid="priority-idle" style={{ background: 'var(--warn-soft)', color: 'var(--ink)', border: '1px solid var(--warn)' }}>
          <span className="flex-1" style={{ minWidth: 240 }}>
            <strong>Wolne miejsca: {freeNow}, a na liście ktoś czeka.</strong> Te miejsca są teraz dostępne w publicznym zapisie
            ({pr.enabled ? 'okno pierwszeństwa minęło albo miejsca zwolniły się bez niego, np. wygasło zaproszenie imienne' : 'automatyczne powiadamianie listy jest wyłączone'}).
            Możesz powiadomić całą listę naraz albo zaprosić wybraną osobę imiennie.
          </span>
          {pr.canStart && <Button size="sm" onClick={() => { setDialogError(null); setAsk({ kind: 'priority-start' }) }}>Powiadom listę teraz</Button>}
        </div>
      )}

      {data && !data.hardCapacity && (
        <div className="px-4 py-3 rounded-[12px] text-sm" role="status" style={{ background: 'var(--warn-soft)', color: 'var(--ink)', border: '1px solid var(--warn)' }}>
          Twardy limit miejsc jest dla tego eventu <strong>wyłączony</strong> — limit jest tylko licznikiem, zapisy działają także po jego przekroczeniu i nikt nie trafia
          na listę oczekujących. Włączysz go w „Edytuj event” (pole „Twardy limit miejsc” pod „Limit miejsc”).
        </div>
      )}

      {notice && (
        <div className="px-4 py-3 rounded-[12px] text-sm flex flex-col gap-2" role="status" style={notice.tone === 'ok' ? { background: 'var(--ok-soft)', color: 'var(--ok)', border: '1px solid var(--ok)' } : { background: 'var(--warn-soft)', color: 'var(--ink)', border: '1px solid var(--warn)' }}>
          <div className="flex items-start gap-3">
            <span className="flex-1">{notice.text}</span>
            <button type="button" onClick={() => setNotice(null)} className="text-xs font-semibold" style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer' }}>zamknij</button>
          </div>
          {notice.link && (
            <div className="flex items-center gap-2 flex-wrap">
              <code className="text-xs break-all" style={{ color: 'var(--ink)' }}>{notice.link}</code>
              <Button size="sm" variant="outline" onClick={() => { void copyText(notice.link ?? '') }}>Kopiuj link</Button>
            </div>
          )}
        </div>
      )}

      {adding && (
        <form className="rounded-[12px] border p-3 flex flex-col gap-2" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }} onSubmit={(e) => { e.preventDefault(); void submitAdd() }}>
          <p className="text-sm font-medium" style={{ color: 'var(--ink)' }}>Dopisz osobę do listy oczekujących</p>
          <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
            <input className={inputCls} style={inputStyle} placeholder="Imię" aria-label="Imię" value={form.firstName} onChange={(e) => setForm({ ...form, firstName: e.target.value })} />
            <input className={inputCls} style={inputStyle} placeholder="Nazwisko" aria-label="Nazwisko" value={form.lastName} onChange={(e) => setForm({ ...form, lastName: e.target.value })} />
            <input className={inputCls} style={inputStyle} placeholder="E-mail" aria-label="E-mail" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            <input className={inputCls} style={inputStyle} placeholder="Telefon (opcjonalnie)" aria-label="Telefon" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            <select className={inputCls} style={inputStyle} aria-label="Kraj" value={form.countryCode} onChange={(e) => setForm({ ...form, countryCode: e.target.value })}>
              {[...countries.common, ...countries.rest].map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
            </select>
            <select className={inputCls} style={inputStyle} aria-label="Język maili" value={form.locale} onChange={(e) => setForm({ ...form, locale: e.target.value })}>
              <option value="pl">Maile po polsku</option>
              <option value="en">Maile po angielsku</option>
              <option value="it">Maile po włosku</option>
              <option value="ko">Maile po koreańsku</option>
              <option value="zh">Maile po chińsku</option>
            </select>
            <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>Dorośli
              <input className={inputCls} style={{ ...inputStyle, width: 70 }} inputMode="numeric" value={form.adults} onChange={(e) => setForm({ ...form, adults: e.target.value.replace(/[^0-9]/g, '') })} />
            </label>
            <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>Dzieci
              <input className={inputCls} style={{ ...inputStyle, width: 70 }} inputMode="numeric" value={form.children} onChange={(e) => setForm({ ...form, children: e.target.value.replace(/[^0-9]/g, '') })} />
            </label>
          </div>
          <input className={inputCls} style={inputStyle} placeholder="Uwaga (opcjonalnie)" aria-label="Uwaga" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          {addError && <p className="text-sm" role="alert" style={{ color: 'var(--err)' }}>{addError}</p>}
          <div className="flex gap-2">
            <Button size="sm" type="submit" disabled={busy}>Dopisz do listy</Button>
            <Button size="sm" type="button" variant="outline" onClick={() => setAdding(false)} disabled={busy}>Anuluj</Button>
          </div>
        </form>
      )}

      {data && (rows.length === 0 ? (
        <p className="text-sm" style={{ color: 'var(--muted)' }}>{data.hardCapacity ? 'Na liście oczekujących nie ma nikogo.' : 'Lista jest pusta.'}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" style={{ borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ color: 'var(--faint)', textAlign: 'left' }}>
                {['Lp.', 'Zgłoszono', 'Osoba i kontakt', 'Kraj', 'Osób', 'Uwaga', 'Stan', ''].map((h) => (
                  <th key={h} className="text-xs font-semibold uppercase tracking-wider px-2 py-2" style={{ borderBottom: '1px solid var(--border)' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((e, i) => {
                const isActive = e.state === 'waiting' || e.state === 'expired' || e.state === 'invited'
                const bad = isActive ? mailNote(e.mailStatus) : null
                return (
                  <tr key={e.id} data-entry-state={e.state} style={{ borderBottom: '1px solid var(--border)', opacity: isActive ? 1 : 0.65 }}>
                    <td className="px-2 py-2 tabular-nums" style={{ color: 'var(--muted)' }}>{isActive ? i + 1 : '—'}</td>
                    <td className="px-2 py-2 whitespace-nowrap" style={{ color: 'var(--muted)' }}>{fmt(e.createdAt)}{e.source === 'ADMIN' ? <><br /><span className="text-xs">dopisał organizator</span></> : null}</td>
                    <td className="px-2 py-2">
                      <strong style={{ color: 'var(--ink)' }}>{e.firstName} {e.lastName}</strong>
                      <br />
                      <a href={`mailto:${e.email}`} style={{ color: 'var(--brand)' }}>{e.email}</a>
                      {e.phone ? <><br /><span style={{ color: 'var(--muted)' }}>{e.phone}</span></> : null}
                    </td>
                    <td className="px-2 py-2" style={{ color: 'var(--ink)' }}>{e.countryCode ? countryName(e.countryCode, 'pl') : '—'}</td>
                    <td className="px-2 py-2 whitespace-nowrap" style={{ color: 'var(--ink)' }}>
                      <strong>{e.people}</strong> <span className="text-xs" style={{ color: 'var(--muted)' }}>({e.adults} dor. + {e.children} dz.)</span>
                    </td>
                    <td className="px-2 py-2" style={{ color: 'var(--ink)', maxWidth: 240 }}>{e.note || '—'}</td>
                    <td className="px-2 py-2">
                      {stateBadge(e)}
                      {(e.inviteCount ?? 0) > 1 && <div className="text-xs" style={{ color: 'var(--muted)' }}>zaproszeń: {e.inviteCount}</div>}
                      {e.priorityNotified && isActive && <div className="text-xs" style={{ color: 'var(--muted)' }}>powiadomiony o wolnych miejscach</div>}
                      {bad && <div className="text-xs" style={{ color: 'var(--err)' }}>{bad}</div>}
                    </td>
                    <td className="px-2 py-2">
                      <div className="flex gap-1.5 flex-wrap justify-end">
                        {(e.state === 'waiting' || e.state === 'expired') && (
                          <Button size="sm" onClick={() => { setDialogError(null); setAsk({ kind: 'invite', entry: e }) }}>{e.state === 'expired' ? 'Zaproś ponownie' : 'Zaproś do rejestracji'}</Button>
                        )}
                        {e.state === 'invited' && (
                          <Button size="sm" variant="outline" onClick={() => { setDialogError(null); setAsk({ kind: 'revoke', entry: e }) }}>Cofnij zaproszenie</Button>
                        )}
                        {isActive && e.link && (
                          <Button size="sm" variant="outline" onClick={() => { void copyText(e.link ?? '').then(() => setNotice({ tone: 'ok', text: `Skopiowano osobisty link: ${e.firstName} ${e.lastName}.${e.state === 'invited' ? '' : ' Bez zaproszenia link pokazuje stan wpisu i pozwala się wypisać, a w trakcie okna pierwszeństwa — także zarejestrować się z puli wolnych miejsc.'}` })) }}>Kopiuj link</Button>
                        )}
                        {isActive && (
                          <Button size="sm" variant="outline" onClick={() => { setDialogError(null); setAsk({ kind: 'remove', entry: e }) }}>Usuń</Button>
                        )}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ))}
      {done.length > 0 && (
        <button type="button" onClick={() => setShowDone((v) => !v)} className="text-xs font-medium self-start" style={{ background: 'none', border: 'none', color: 'var(--brand)', cursor: 'pointer', padding: 0 }}>
          {showDone ? 'Ukryj zakończone wpisy' : `Pokaż zakończone wpisy (${done.length}): zarejestrowani, wypisani, usunięci`}
        </button>
      )}

      {/* Zgłoszenia, które trzymają miejsce bez żadnej wpłaty */}
      <div className="rounded-[12px] border p-3 flex flex-col gap-2" data-testid="unpaid-holders" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
        <div className="flex items-center gap-2 flex-wrap">
          <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>Trzymają miejsce bez żadnej wpłaty</p>
          <label className="text-xs flex items-center gap-1.5" style={{ color: 'var(--muted)' }}>
            od co najmniej
            <select value={minDays} onChange={(e) => setMinDays(parseInt(e.target.value))} className="rounded-[8px] border px-2 py-1 text-xs" style={inputStyle} aria-label="Minimalna liczba dni bez wpłaty">
              <option value={0}>0 dni (wszystkie)</option>
              <option value={3}>3 dni</option>
              <option value={7}>7 dni</option>
              <option value={14}>14 dni</option>
            </select>
          </label>
          <span className="text-xs" style={{ color: 'var(--muted)' }}>{holders.length} zgłoszeń · {holdersPeople} os.</span>
        </div>
        <p className="text-xs" style={{ color: 'var(--muted)' }}>
          Zgłoszenie trzyma miejsce od chwili zapisu, także bez zadatku. System niczego nie wygasza sam: miejsce zwalnia dopiero „Anuluj zgłoszenie”
          (otwórz zgłoszenie ▸ „Anuluj zgłoszenie”). {pr?.enabled ? 'Po anulowaniu, jeśli na liście ktoś czeka, system sam powiadomi całą listę (okno pierwszeństwa).' : 'Zwolnione miejsce nie trafia samo do nikogo z listy oczekujących.'}
        </p>
        {holders.length > 0 && (
          <ul className="flex flex-col gap-1">
            {holders.slice(0, 50).map((h) => (
              <li key={h.reg.reg.id} className="flex items-center gap-2 flex-wrap text-sm">
                <span style={{ color: 'var(--ink)' }}><strong>{h.reg.reg.contact.firstName} {h.reg.reg.contact.lastName}</strong> · {h.people} os. · bez wpłaty od {h.days} {h.days === 1 ? 'dnia' : 'dni'}</span>
                <button type="button" onClick={() => onOpen(h.reg.reg)} className="text-xs font-semibold underline" style={{ background: 'none', border: 'none', color: 'var(--brand)', cursor: 'pointer', padding: 0 }}>otwórz zgłoszenie</button>
              </li>
            ))}
            {holders.length > 50 && <li className="text-xs" style={{ color: 'var(--muted)' }}>…i {holders.length - 50} kolejnych (filtr „Do zapłaty” na liście zgłoszeń pokazuje wszystkie).</li>}
          </ul>
        )}
      </div>

      {ask?.kind === 'invite' && (
        <ConfirmDialog
          title={ask.warning ? 'Zaproszenie przekroczy limit miejsc' : 'Zaprosić do rejestracji?'}
          confirmLabel={ask.warning ? `Zaproś mimo to (limit przekroczony o ${ask.overBy ?? '?'})` : 'Zaproś i zarezerwuj miejsca'}
          tone={ask.warning ? 'danger' : 'default'}
          busy={busy}
          error={dialogError}
          onClose={() => setAsk(null)}
          onConfirm={() => { void doInvite(ask.entry, !!ask.warning) }}
        >
          <p><strong>{ask.entry.firstName} {ask.entry.lastName}</strong> ({ask.entry.email}) — {ask.entry.people} os.</p>
          {ask.warning ? (
            <p role="alert" style={{ color: 'var(--err)' }}>{ask.warning} Nic jeszcze nie zostało zmienione.</p>
          ) : (
            <ul className="list-disc pl-5 flex flex-col gap-1">
              <li>Gość dostanie mail z osobistym linkiem do zwykłego formularza (z wyborem pokoju i płatnością).</li>
              <li>Na {data?.inviteHours ?? 72} godz. zarezerwujemy dla niego {ask.entry.people} {ask.entry.people === 1 ? 'miejsce' : 'miejsc(a)'} — liczą się do limitu.</li>
              <li>Cena będzie liczona według cennika z dnia rejestracji przez link (mail o tym mówi).</li>
              <li>Po terminie rezerwacja znika sama, a wpis wraca na listę ze znacznikiem „zaproszenie wygasło”.</li>
            </ul>
          )}
        </ConfirmDialog>
      )}
      {ask?.kind === 'revoke' && (
        <ConfirmDialog title="Cofnąć zaproszenie?" confirmLabel="Cofnij zaproszenie" busy={busy} error={dialogError} onClose={() => setAsk(null)} onConfirm={() => { void doRevoke(ask.entry) }}>
          <p><strong>{ask.entry.firstName} {ask.entry.lastName}</strong> — rezerwacja {ask.entry.people} os. zniknie, a wpis wróci na listę. Link z maila przestanie dawać rezerwację. {pr?.enabled
            ? 'Uwaga: zwolnione w ten sposób miejsca uruchomią okno pierwszeństwa — wszyscy czekający (także ta osoba) dostaną mail „zwolniły się miejsca”.'
            : 'Gość nie dostanie żadnej wiadomości.'}</p>
        </ConfirmDialog>
      )}
      {ask?.kind === 'priority-start' && (
        <ConfirmDialog title="Powiadomić listę oczekujących teraz?" confirmLabel="Powiadom listę i wstrzymaj publiczny zapis" busy={busy} error={dialogError} onClose={() => setAsk(null)} onConfirm={() => { void doPriorityStart() }}>
          <ul className="list-disc pl-5 flex flex-col gap-1">
            <li>Mail „zwolniły się miejsca” dostaną wszyscy czekający na liście: <strong>{waitingNow}</strong> (każdy w swoim języku, z osobistym linkiem).</li>
            <li>To nie jest rezerwacja: wolne miejsca ({freeNow}) dostaje ten, kto pierwszy wypełni formularz; grupa musi zmieścić się w całości.</li>
            <li>Przez {pr?.hours ?? 12} godz. te miejsca nie będą dostępne w publicznym zapisie (strona eventu pokaże komplet). Potem staną się publiczne same.</li>
            <li>Okno możesz zakończyć wcześniej przyciskiem „Zakończ okno teraz”.</li>
          </ul>
        </ConfirmDialog>
      )}
      {ask?.kind === 'priority-end' && (
        <ConfirmDialog title="Zakończyć okno pierwszeństwa teraz?" confirmLabel="Zakończ okno — udostępnij miejsca publicznie" tone="danger" busy={busy} error={dialogError} onClose={() => setAsk(null)} onConfirm={() => { void doPriorityEnd() }}>
          <p>Wolne miejsca ({pr?.free ?? freeNow}) staną się od razu dostępne w publicznym zapisie — osoby z listy stracą pierwszeństwo, które miały mieć do {fmt(pr?.until)}. Nikt nie dostanie maila; linki z wysłanych maili dalej prowadzą do formularza, ale na równych zasadach z resztą.</p>
        </ConfirmDialog>
      )}
      {ask?.kind === 'remove' && (
        <ConfirmDialog title="Usunąć z listy oczekujących?" confirmLabel="Usuń z listy" tone="danger" busy={busy} error={dialogError} onClose={() => setAsk(null)} onConfirm={() => { void doRemove(ask.entry) }}>
          <p><strong>{ask.entry.firstName} {ask.entry.lastName}</strong> ({ask.entry.people} os.) zniknie z listy{ask.entry.state === 'invited' ? `, a zarezerwowane dla niego miejsca wrócą do puli${pr?.enabled ? ' (jeśli ktoś jeszcze czeka — system powiadomi listę)' : ''}` : ''}. Wpis zostanie w historii jako „usunięty przez organizatora”. Gość nie dostanie żadnej wiadomości.</p>
        </ConfirmDialog>
      )}
    </section>
  )
}
