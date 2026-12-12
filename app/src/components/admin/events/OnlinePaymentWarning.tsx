import { useEffect, useState } from 'react'
import { AlertTriangle } from 'lucide-react'
import { getOnlinePaymentsStatus, type OnlinePaymentsStatus } from '@/lib/api'

/**
 * Informacja / ostrzeżenie pod „Płatność online” w edycji eventu. Metoda ONLINE włącza WSZYSTKIE skonfigurowane
 * kanały online: Tpay (BLIK · szybki przelew — tylko PLN, goście z Polski) i Stripe (karta — każdy gość,
 * PLN / EUR / USD). Ostrzegamy, gdy goście (albo ich część) płatności online nie zobaczą oraz gdy Stripe działa
 * w środowisku testowym. Samo zaznaczenie nie jest blokowane.
 * `currency` = waluta bazowa eventu; `currencies` = wszystkie waluty cenników eventu (gdy rodzic je zna).
 */
export default function OnlinePaymentWarning({ enabled, currency, currencies }: { enabled: boolean; currency: string; currencies?: string[] }) {
  const [status, setStatus] = useState<OnlinePaymentsStatus | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!enabled || status || failed) return
    let alive = true
    getOnlinePaymentsStatus()
      .then((s) => { if (alive) setStatus(s) })
      .catch(() => { if (alive) setFailed(true) })
    return () => { alive = false }
  }, [enabled, status, failed])

  if (!enabled) return null
  const tpayReady = !!status?.ready
  const stripeReady = !!status?.stripe?.ready
  const all = [...new Set([currency, ...(currencies ?? [])].map((c) => String(c || 'PLN').toUpperCase()))]
  const STRIPE_CUR = ['PLN', 'EUR', 'USD']
  const problems: string[] = []
  const notes: string[] = []
  if (failed) problems.push('Nie udało się sprawdzić konfiguracji płatności online (API może wymagać wdrożenia nowej wersji).')
  if (status) {
    if (!tpayReady && !stripeReady) {
      // (a) żaden dostawca niegotowy
      const why = status.mode !== 'tpay' && !status.stripe?.enabled
        ? 'płatności online nie są włączone na serwerze (PAYMENTS_MODE)'
        : `konfiguracja jest niepełna (brakuje: ${[...(status.mode === 'tpay' ? status.missing : []), ...(status.stripe?.enabled ? status.stripe.missing : [])].join(', ') || 'sprawdź Ustawienia'})`
      problems.push(`Żaden operator płatności online nie jest gotowy — ${why}. Goście nie zobaczą płatności online.`)
    } else if (tpayReady && !stripeReady) {
      // (b) tylko Tpay
      notes.push(`BLIK · szybki przelew (Tpay${status.env === 'sandbox' ? ', środowisko testowe' : ''}). Widoczna tylko dla zgłoszeń z Polski w złotych (kraj zamieszkania, a gdy go brak — polski język strony).`)
      problems.push('Karta (Stripe) nie jest skonfigurowana: kartą nie zapłaci nikt, a goście spoza Polski nie zobaczą płatności online (płacą przelewem).')
      if (currency !== 'PLN') problems.push(`Tpay przyjmuje tylko złotówki, a waluta bazowa eventu to ${currency} — goście nie zobaczą płatności online.`)
    } else if (!tpayReady && stripeReady) {
      // (c) tylko Stripe
      notes.push('Karta (Stripe) — dla wszystkich gości, w walucie zgłoszenia (PLN / EUR / USD).')
      problems.push('BLIK · szybki przelew (Tpay) jest niedostępny — wszyscy goście, także z Polski, płacą online kartą.')
    } else {
      notes.push('BLIK · szybki przelew (Tpay) dla zgłoszeń z Polski w złotych oraz karta (Stripe) dla wszystkich gości, w walucie zgłoszenia (PLN / EUR / USD).')
    }
    // (d) cennik w walucie, której żaden gotowy dostawca nie obsługuje
    const unsupported = all.filter((c) => !((stripeReady && STRIPE_CUR.includes(c)) || (tpayReady && c === 'PLN')))
    if ((tpayReady || stripeReady) && unsupported.length > 0 && !(tpayReady && !stripeReady)) {
      problems.push(`Cennik w walucie ${unsupported.join(', ')} nie jest obsługiwany przez żadnego operatora — goście z taką walutą zgłoszenia nie zobaczą płatności online.`)
    }
    // (e) Stripe w środowisku testowym
    if (stripeReady && status.stripe?.env === 'test') {
      problems.push('Stripe działa w środowisku TESTOWYM: wpłaty kartami testowymi są księgowane i potwierdzają zgłoszenia, choć pieniądze nie wpływają. Nie włączaj płatności online na prawdziwym evencie, dopóki STRIPE_ENV to test.')
    }
  }
  if (problems.length === 0 && notes.length === 0) return null
  return (
    <div className="flex flex-col gap-1.5">
      {notes.map((n) => <p key={n} className="text-xs" style={{ color: 'var(--muted)' }}>{n}</p>)}
      {problems.length > 0 && (
        <div className="flex items-start gap-2 text-xs px-3 py-2 rounded-[10px]" role="alert" style={{ background: 'var(--warn-soft)', color: 'var(--ink)', border: '1px solid var(--warn)' }}>
          <AlertTriangle size={14} style={{ color: 'var(--warn)', flexShrink: 0, marginTop: 1 }} />
          <div className="flex flex-col gap-1">
            {problems.map((p) => <span key={p}>{p}</span>)}
            <span style={{ color: 'var(--muted)' }}>Stan konfiguracji: Ustawienia ▸ Płatności online.</span>
          </div>
        </div>
      )}
    </div>
  )
}
