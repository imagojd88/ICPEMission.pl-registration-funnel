import { useCallback, useEffect, useMemo, useState } from 'react'
import { Download, CheckCircle2 } from 'lucide-react'
import Button from '@/components/ui/Button'
import { acceptDiets, getCardOverview, type CardOverview } from '@/lib/cardApi'
import { arrivalsCsvRows } from '@icpe/shared'

type View = 'completeness' | 'diets' | 'arrivals'

const MISSING_PL: Record<string, string> = { arrival: 'przyjazd', departure: 'wyjazd', citizenship: 'obywatelstwo', passport: 'paszport' }
const MODE_PL: Record<string, string> = { PLANE: 'samolot', TRAIN: 'pociąg', BUS: 'autokar', CAR: 'samochód', OTHER: 'inne' }

function downloadCsv(name: string, rows: string[][]) {
  const esc = (v: string) => (/[";\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  const blob = new Blob(['\ufeff' + rows.map((r) => r.map(esc).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

/**
 * „Zgłoszenia” ▸ „Karty uczestników” (docs/24): kompletność kart, kolejka diet do akceptacji, przyjazdy i wyjazdy
 * z prośbami o transport (CSV). Bez danych paszportów — tylko „jest / brak”.
 */
export default function CardOverviewPanel({ instanceId, eventTitle, onOpenCard }: { instanceId: string; eventTitle: string; onOpenCard: (registrationId: string) => void }) {
  const [data, setData] = useState<CardOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<View>('completeness')
  const [onlyIncomplete, setOnlyIncomplete] = useState(true)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(() => {
    setError(null)
    getCardOverview(instanceId).then(setData).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [instanceId])
  useEffect(() => { load() }, [load])

  const active = useMemo(() => (data?.registrations ?? []).filter((r) => r.status !== 'CANCELLED'), [data])
  const pendingDiets = useMemo(
    () => active.flatMap((r) => r.people.filter((p) => p.dietary && (p.dietStatus === 'PENDING' || p.dietStatus === null)).map((p) => ({ ...p, regId: r.id, registrant: r.registrant }))),
    [active],
  )
  const contactDiets = useMemo(
    () => active.flatMap((r) => r.people.filter((p) => p.dietStatus === 'NEEDS_CONTACT').map((p) => ({ ...p, regId: r.id, registrant: r.registrant }))),
    [active],
  )

  if (error) return <p className="text-sm" role="alert" style={{ color: 'var(--err)' }}>{error}</p>
  if (!data) return <p className="text-sm" style={{ color: 'var(--faint)' }}>Wczytywanie kart…</p>

  const complete = active.filter((r) => r.completeness.complete).length
  const transportReq = data.arrivals.filter((a) => a.transportHelp === 'REQUESTED').length
  const list = onlyIncomplete ? active.filter((r) => !r.completeness.complete) : active
  const slug = eventTitle.toLowerCase().replace(/[^a-z0-9ąćęłńóśźż]+/gi, '-').replace(/^-|-$/g, '') || 'event'

  return (
    <div className="rounded-[15px] border flex flex-col gap-3 p-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
      <div className="flex items-center gap-2 flex-wrap">
        <p className="font-bold text-sm flex-1" style={{ color: 'var(--ink)' }}>Karty uczestników — {eventTitle}</p>
        {!data.enabled && <span className="text-xs" style={{ color: 'var(--warn)' }}>Karta jest wyłączona w tym evencie (Edytuj event ▸ Karta uczestnika).</span>}
        <Button variant="ghost" size="sm" onClick={load}>Odśwież</Button>
      </div>
      <div className="flex gap-2 flex-wrap text-sm">
        {([
          ['completeness', `Kompletność: ${complete}/${active.length}`],
          ['diets', `Diety do akceptacji: ${pendingDiets.length}${contactDiets.length ? ` (+${contactDiets.length} kontakt)` : ''}`],
          ['arrivals', `Przyjazdy i transport${transportReq ? ` (${transportReq} próśb)` : ''}`],
        ] as Array<[View, string]>).map(([v, label]) => (
          <button key={v} type="button" onClick={() => { setView(v); setNotice(null) }} className="px-3 py-1.5 rounded-[10px] border" style={{ background: view === v ? 'var(--brand-soft)' : 'var(--surface)', borderColor: view === v ? 'var(--brand)' : 'var(--border)', color: view === v ? 'var(--brand)' : 'var(--ink)', cursor: 'pointer' }}>
            {label}
          </button>
        ))}
      </div>
      {notice && <p className="text-sm" role="status" style={{ color: 'var(--ok)' }}>{notice}</p>}

      {view === 'completeness' && (
        <>
          <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>
            <input type="checkbox" checked={onlyIncomplete} onChange={(e) => setOnlyIncomplete(e.target.checked)} /> tylko niekompletne
          </label>
          <div className="flex flex-col divide-y" style={{ borderColor: 'var(--border)' }}>
            {list.length === 0 && <p className="text-sm py-2" style={{ color: 'var(--muted)' }}>Brak zgłoszeń do pokazania.</p>}
            {list.map((r) => (
              <button key={r.id} type="button" onClick={() => onOpenCard(r.id)} className="py-2 text-left flex flex-col gap-0.5" style={{ background: 'none', border: 'none', cursor: 'pointer' }}>
                <span className="text-sm flex items-center gap-2" style={{ color: 'var(--ink)' }}>
                  {r.completeness.complete ? <CheckCircle2 size={14} style={{ color: 'var(--ok)' }} /> : null}
                  <strong>{r.registrant || r.email}</strong> · {r.completeness.done}/{r.completeness.total}
                  {r.status === 'WAITLIST' && <span className="text-xs" style={{ color: 'var(--muted)' }}>(lista rezerwowa)</span>}
                  {r.flags.dietPending > 0 && <span className="text-xs" style={{ color: 'var(--warn)' }}>· dieta czeka</span>}
                  {r.flags.transportRequested > 0 && <span className="text-xs" style={{ color: 'var(--brand)' }}>· transport</span>}
                </span>
                {!r.completeness.complete && (
                  <span className="text-xs" style={{ color: 'var(--muted)' }}>
                    brakuje: {r.completeness.missing.map((m) => `${MISSING_PL[m.key]}${m.participantId ? ` (${r.people.find((p) => p.id === m.participantId)?.name ?? ''})` : ''}`).join(', ')}
                  </span>
                )}
              </button>
            ))}
          </div>
          <p className="text-xs" style={{ color: 'var(--faint)' }}>Przypomnienia mailowe o karcie — w kolejnym etapie. Do tego czasu możesz wysłać gościom link do strony zgłoszenia.</p>
        </>
      )}

      {view === 'diets' && (
        <>
          {pendingDiets.length === 0 && <p className="text-sm" style={{ color: 'var(--muted)' }}>Nie ma diet czekających na akceptację.</p>}
          {pendingDiets.length > 0 && (
            <>
              <div className="flex gap-2 flex-wrap">
                <Button variant="outline" size="sm" onClick={() => setPicked(new Set(pendingDiets.map((p) => p.id)))}>Zaznacz wszystkie</Button>
                <Button
                  size="sm"
                  disabled={busy || picked.size === 0}
                  onClick={async () => {
                    setBusy(true)
                    try {
                      const r = await acceptDiets(instanceId, [...picked])
                      setNotice(`Zaakceptowano diety: ${r.accepted} os.`)
                      setPicked(new Set())
                      load()
                    } catch (e) {
                      setError(e instanceof Error ? e.message : String(e))
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  Akceptuj zaznaczone ({picked.size})
                </Button>
              </div>
              <div className="flex flex-col gap-1">
                {pendingDiets.map((p) => (
                  <label key={p.id} className="text-sm flex items-start gap-2" style={{ color: 'var(--ink)' }}>
                    <input type="checkbox" className="mt-1" checked={picked.has(p.id)} onChange={(e) => setPicked((s) => { const n = new Set(s); if (e.target.checked) n.add(p.id); else n.delete(p.id); return n })} />
                    <span><strong>{p.name}</strong>: {p.dietary} <button type="button" className="text-xs underline ml-1" style={{ color: 'var(--brand)', background: 'none', border: 'none', cursor: 'pointer' }} onClick={() => onOpenCard(p.regId)}>karta</button></span>
                  </label>
                ))}
              </div>
            </>
          )}
          {contactDiets.length > 0 && (
            <div className="flex flex-col gap-1">
              <span className="text-xs font-semibold" style={{ color: 'var(--warn)' }}>Prośba o kontakt (czeka na odpowiedź gościa):</span>
              {contactDiets.map((p) => (
                <button key={p.id} type="button" onClick={() => onOpenCard(p.regId)} className="text-sm text-left" style={{ color: 'var(--ink)', background: 'none', border: 'none', cursor: 'pointer' }}>
                  {p.name}: {p.dietary}
                </button>
              ))}
            </div>
          )}
        </>
      )}

      {view === 'arrivals' && (
        <>
          <div className="flex gap-2 flex-wrap">
            <Button variant="outline" size="sm" onClick={() => downloadCsv(`przyjazdy-${slug}.csv`, arrivalsCsvRows(data.arrivals))}><Download size={14} /> CSV: wszystkie</Button>
            <Button variant="outline" size="sm" onClick={() => downloadCsv(`transport-${slug}.csv`, arrivalsCsvRows(data.arrivals, true))}><Download size={14} /> CSV: prośby o transport</Button>
          </div>
          {data.arrivals.length === 0 && <p className="text-sm" style={{ color: 'var(--muted)' }}>Nikt jeszcze nie podał danych podróży.</p>}
          <div className="overflow-x-auto">
            <table className="text-sm w-full">
              <thead>
                <tr style={{ color: 'var(--muted)' }} className="text-xs text-left">
                  <th className="py-1 pr-3">Kierunek</th><th className="pr-3">Dzień</th><th className="pr-3">Godz.</th><th className="pr-3">Środek</th><th className="pr-3">Lotnisko / lot</th><th className="pr-3">Osoby</th><th className="pr-3">Transport</th>
                </tr>
              </thead>
              <tbody>
                {data.arrivals.map((a, i) => (
                  <tr key={i} className="align-top" style={{ color: 'var(--ink)', borderTop: '1px solid var(--border)', cursor: 'pointer' }} onClick={() => onOpenCard(a.registrationId)}>
                    <td className="py-1 pr-3">{a.direction === 'ARRIVAL' ? 'przyjazd' : 'wyjazd'}</td>
                    <td className="pr-3 whitespace-nowrap">{a.date}</td>
                    <td className="pr-3">{a.time}</td>
                    <td className="pr-3">{MODE_PL[a.mode] ?? a.mode}</td>
                    <td className="pr-3">{[a.airport, a.flightNo].filter(Boolean).join(' · ')}</td>
                    <td className="pr-3">{a.persons}: {a.names}</td>
                    <td className="pr-3" style={{ color: a.transportHelp === 'HANDLED' ? 'var(--ok)' : a.transportHelp === 'REQUESTED' ? 'var(--brand)' : 'var(--faint)' }}>
                      {a.transportHelp === 'REQUESTED' ? `prośba (${a.transportPersons ?? a.persons} os.)` : a.transportHelp === 'HANDLED' ? 'załatwione' : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
