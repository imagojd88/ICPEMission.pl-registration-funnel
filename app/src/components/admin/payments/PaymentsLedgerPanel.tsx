import { useCallback, useEffect, useState } from 'react'
import { Download, RefreshCw } from 'lucide-react'
import Button from '@/components/ui/Button'
import { getPaymentsLedger, type PaymentsLedger } from '@/lib/api'
import { buildLedgerCsv, filterLedgerRows, ledgerChannelLabel } from '@/lib/paymentsLedgerExport'
import { downloadCsv, registrationsCsvFilename } from '@/lib/registrationsExport'

/** Kwota z walutą: PLN → „120 zł”, inne → „120 EUR”. */
function zl(n: number, currency?: string | null): string {
  const v = Math.round((Number(n) || 0) * 100) / 100
  const cur = String(currency || 'PLN').toUpperCase()
  return `${Number.isInteger(v) ? v : v.toFixed(2).replace('.', ',')} ${cur === 'PLN' ? 'zł' : cur}`
}

const ONLINE = ['stripe', 'tpay']

/**
 * „Płatności” ▸ sekcja „Online — prowizje i netto” + „Eksport dla księgowości (CSV)”.
 * Osobny wiersz dla każdej waluty WPŁATY i operatora, bez sumowania między walutami. Brutto i zwroty
 * w walucie wpłaty; prowizje i netto w walucie rozliczenia (salda Stripe). Wpłaty testowe poza sumami.
 * Dane: `GET /admin/instances/:id/payments-ledger` (nowe API; na starszym sekcja się nie pokazuje).
 */
export default function PaymentsLedgerPanel({ instanceId, eventTitle, refreshKey }: { instanceId: string; eventTitle: string; refreshKey?: number | string }) {
  const [ledger, setLedger] = useState<PaymentsLedger | null>(null)
  const [unavailable, setUnavailable] = useState(false)
  const [loading, setLoading] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [withTest, setWithTest] = useState(false)

  const load = useCallback(async () => {
    if (!instanceId) return
    setLoading(true)
    try {
      setLedger(await getPaymentsLedger(instanceId))
      setUnavailable(false)
    } catch {
      // Starsze API (przed wdrożeniem) nie ma tego adresu — sekcja po prostu się nie pokazuje.
      setLedger(null)
      setUnavailable(true)
    } finally {
      setLoading(false)
    }
  }, [instanceId])

  useEffect(() => { void load() }, [load, refreshKey])

  if (!instanceId || unavailable || !ledger) return null
  const online = ledger.totals.filter((t) => ONLINE.includes(t.provider) && (t.grossCount > 0 || t.refundsCount > 0 || t.testCount > 0))
  const exportRows = filterLedgerRows(ledger.rows, { from: from || undefined, to: to || undefined, includeTest: withTest })

  function exportCsv() {
    if (!ledger) return
    const csv = buildLedgerCsv(ledger.rows, { from: from || undefined, to: to || undefined, includeTest: withTest })
    downloadCsv(registrationsCsvFilename(eventTitle || ledger.event, new Date(), 'ksiegowosc'), csv)
  }

  const cell = 'px-3 py-2 text-sm'
  return (
    <div className="rounded-[15px] border p-4 flex flex-col gap-3" style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: '0 2px 12px rgba(0,0,0,0.06)' }}>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <p className="text-xs uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Online — prowizje i netto</p>
        <Button size="sm" variant="ghost" onClick={() => { void load() }} disabled={loading}><RefreshCw size={13} /> Odśwież</Button>
      </div>

      {online.length === 0 ? (
        <p className="text-sm" style={{ color: 'var(--muted)' }}>Brak wpłat online w tym evencie.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full" style={{ borderCollapse: 'collapse', color: 'var(--ink)' }}>
            <thead>
              <tr className="text-xs text-left" style={{ color: 'var(--muted)' }}>
                {['Waluta wpłat', 'Operator', 'Wpłaty brutto', 'Zwroty', 'Prowizje', 'Netto', 'Bez danych'].map((h) => <th key={h} className="px-3 py-1.5 font-semibold">{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {online.map((t) => {
                const isStripe = t.provider === 'stripe'
                return (
                  <tr key={`${t.currency}-${t.provider}`} style={{ borderTop: '1px solid var(--border)' }}>
                    <td className={cell}><strong>{t.currency}</strong></td>
                    <td className={cell}>{ledgerChannelLabel(t.provider)}</td>
                    <td className={cell}>
                      {zl(t.gross, t.currency)} <span style={{ color: 'var(--muted)' }}>({t.grossCount})</span>
                      {t.testCount > 0 && <span className="block text-xs" style={{ color: 'var(--err)' }}>+ {t.testCount} testowych (poza sumą)</span>}
                    </td>
                    <td className={cell}>{t.refundsCount > 0 ? <>{zl(t.refunds, t.currency)} <span style={{ color: 'var(--muted)' }}>({t.refundsCount})</span></> : '0'}</td>
                    <td className={cell}>
                      {isStripe ? (t.settlement.length > 0 ? t.settlement.map((s) => <span key={s.currency} className="block">{zl(s.fee, s.currency)}{s.currency === t.currency && t.gross > 0 ? ` (${((s.fee / t.gross) * 100).toFixed(2).replace('.', ',')}%)` : ''}</span>) : '—') : '—'}
                    </td>
                    <td className={cell}>
                      {isStripe
                        ? (t.settlement.length > 0
                          ? t.settlement.map((s) => (
                              <span key={s.currency} className="block">
                                <strong>{zl(s.net, s.currency)}</strong>
                                {s.currency !== t.currency && <span className="text-xs" style={{ color: 'var(--muted)' }}> (rozliczone w {s.currency})</span>}
                              </span>
                            ))
                          : '—')
                        : <span className="text-xs" style={{ color: 'var(--muted)' }}>prowizja Tpay wg faktur / raportów z panelu Tpay</span>}
                    </td>
                    <td className={cell} style={{ color: isStripe && t.missing > 0 ? 'var(--warn)' : 'var(--muted)' }} title={isStripe && t.missing > 0 ? 'Wpłaty, dla których prowizja jeszcze nie spłynęła ze Stripe — suma prowizji i netto jest niepełna' : undefined}>
                      {isStripe ? t.missing : '—'}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {online.some((t) => t.provider === 'stripe' && t.missing > 0) && (
        <p className="text-xs" style={{ color: 'var(--warn)' }}>
          Dla części wpłat kartą prowizja jeszcze nie spłynęła ze Stripe (zwykle do godziny po płatności) — prowizje i netto powyżej NIE są pełną sumą.
        </p>
      )}

      <div className="flex items-end gap-3 flex-wrap pt-1" style={{ borderTop: '1px solid var(--border)' }}>
        <label className="flex flex-col gap-1 text-xs" style={{ color: 'var(--muted)' }}>
          Od dnia
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="rounded-[10px] border px-2 py-1.5 text-sm" style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)' }} />
        </label>
        <label className="flex flex-col gap-1 text-xs" style={{ color: 'var(--muted)' }}>
          Do dnia
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="rounded-[10px] border px-2 py-1.5 text-sm" style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)' }} />
        </label>
        <label className="flex items-center gap-2 text-sm pb-1.5" style={{ color: 'var(--ink)' }}>
          <input type="checkbox" checked={withTest} onChange={(e) => setWithTest(e.target.checked)} /> z testowymi
        </label>
        <Button size="sm" variant="outline" onClick={exportCsv} disabled={exportRows.length === 0}>
          <Download size={13} /> Eksport dla księgowości (CSV) · {exportRows.length}
        </Button>
        <span className="text-xs pb-1.5" style={{ color: 'var(--faint)' }}>
          Każdy ruch osobno: wpłaty, zwroty, spory; wszystkie kanały. Puste daty = cały event. Wypłat ze Stripe (payouts) plik nie zawiera.
        </span>
      </div>
    </div>
  )
}
