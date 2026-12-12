import { useCallback, useEffect, useState } from 'react'
import { CreditCard, CheckCircle2, XCircle, AlertTriangle, Copy, Check, RefreshCw } from 'lucide-react'
import Button from '@/components/ui/Button'
import { getOnlinePaymentsStatus, type OnlinePaymentsStatus } from '@/lib/api'

const KEY_LABELS: Array<[keyof OnlinePaymentsStatus['keys'], string]> = [
  ['clientId', 'TPAY_CLIENT_ID'],
  ['clientSecret', 'TPAY_CLIENT_SECRET'],
  ['merchantId', 'TPAY_MERCHANT_ID'],
  ['securityCode', 'TPAY_SECURITY_CODE'],
  ['apiPublicUrl', 'API_PUBLIC_URL'],
]

/**
 * Kafel „Płatności online” w Ustawieniach — dwa bloki: Tpay (BLIK · szybki przelew, PLN) i Stripe (karta,
 * PLN / EUR / USD). Tryb, środowisko, czy klucze są ustawione (tylko tak / nie — API nie zwraca żadnych
 * wartości kluczy), adres powiadomień Tpay i adres webhooka Stripe z listą zdarzeń do zaznaczenia.
 * Konfiguracja siedzi w ENV na Renderze; tu jest wyłącznie podgląd.
 */
export default function OnlinePaymentsSettings() {
  const [status, setStatus] = useState<OnlinePaymentsStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [copied, setCopied] = useState(false)
  const [copiedStripe, setCopiedStripe] = useState<null | 'url' | 'events'>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setStatus(await getOnlinePaymentsStatus())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Błąd')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  async function copyUrl() {
    if (!status?.notificationUrl) return
    try {
      await navigator.clipboard.writeText(status.notificationUrl)
      setCopied(true)
      setTimeout(() => setCopied(false), 1800)
    } catch {
      /* schowek niedostępny — adres można zaznaczyć ręcznie */
    }
  }

  async function copyStripe(what: 'url' | 'events') {
    const text = what === 'url' ? status?.stripe?.webhookUrl : status?.stripe?.events.join('\n')
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopiedStripe(what)
      setTimeout(() => setCopiedStripe(null), 1800)
    } catch {
      /* schowek niedostępny — tekst można zaznaczyć ręcznie */
    }
  }

  const yesNo = (ok: boolean) =>
    ok ? (
      <span className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--ok)' }}><CheckCircle2 size={13} /> ustawione</span>
    ) : (
      <span className="inline-flex items-center gap-1 text-xs font-semibold" style={{ color: 'var(--err)' }}><XCircle size={13} /> brak</span>
    )

  return (
    <div className="rounded-[15px] border overflow-hidden" style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: '0 2px 12px rgba(0,0,0,0.06)' }}>
      <div className="px-5 py-3 flex items-center justify-between gap-3" style={{ borderBottom: '1px solid var(--border)' }}>
        <p className="font-bold text-sm flex items-center gap-2" style={{ color: 'var(--ink)' }}><CreditCard size={16} /> Płatności online</p>
        <Button size="sm" variant="ghost" onClick={() => { void load() }} disabled={loading}>
          <RefreshCw size={13} /> Odśwież
        </Button>
      </div>
      <div className="px-5 py-4 flex flex-col gap-3 text-sm" style={{ color: 'var(--ink)' }}>
        {error && (
          <p className="text-xs" style={{ color: 'var(--err)' }}>
            Nie udało się wczytać stanu płatności online ({error}). Jeśli API nie zostało jeszcze wdrożone w nowej wersji, zrób Manual Deploy `icpe-api`.
          </p>
        )}
        {!status && !error && <p className="text-xs" style={{ color: 'var(--faint)' }}>Ładowanie…</p>}
        {status && (
          <>
            <p className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Tpay — BLIK · szybki przelew (tylko PLN, goście z Polski)</p>
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              <span>Tryb: <strong>{status.mode === 'tpay' ? 'Tpay' : 'wyłączone (mock)'}</strong></span>
              <span>Środowisko: <strong>{status.env === 'production' ? 'produkcja' : 'sandbox (testowe)'}</strong></span>
              <span>
                Stan:{' '}
                <strong style={{ color: status.ready ? 'var(--ok)' : 'var(--muted)' }}>
                  {status.ready ? 'gotowe — goście z Polski widzą płatność online' : status.mode === 'tpay' ? 'niepełna konfiguracja' : 'goście nie widzą płatności online'}
                </strong>
              </span>
            </div>

            {status.testModeOnProduction && (
              <div className="flex items-start gap-2 text-xs px-3 py-2 rounded-[10px]" role="alert" style={{ background: 'var(--err-soft)', color: 'var(--ink)', border: '1px solid var(--err)' }}>
                <AlertTriangle size={14} style={{ color: 'var(--err)', flexShrink: 0, marginTop: 1 }} />
                <span>
                  <strong>TPAY_ALLOW_TEST_MODE jest włączone na produkcji.</strong> System przyjmuje testowe wpłaty Tpay: są księgowane
                  (ze znacznikiem TEST) i potwierdzają zgłoszenia, choć żadne pieniądze nie wpływają. Po zakończeniu testów ustaw
                  TPAY_ALLOW_TEST_MODE=false na Renderze i wyłącz tryb testowy w panelu Tpay.
                </span>
              </div>
            )}
            {status.mode === 'tpay' && status.env === 'sandbox' && (
              <p className="text-xs" style={{ color: 'var(--muted)' }}>
                Sandbox: wpłaty są testowe (znacznik TEST w „Płatności”), ale potwierdzają zgłoszenia jak prawdziwe. Nie włączaj płatności online na prawdziwym evencie, dopóki środowisko to sandbox.
              </p>
            )}

            <div className="flex flex-col gap-1.5">
              {KEY_LABELS.map(([k, label]) => (
                <div key={k} className="flex items-center justify-between gap-3">
                  <span className="font-mono text-xs" style={{ color: 'var(--muted)' }}>{label}</span>
                  {yesNo(status.keys[k])}
                </div>
              ))}
              <div className="flex items-center justify-between gap-3">
                <span className="font-mono text-xs" style={{ color: 'var(--muted)' }}>TPAY_ALLOW_TEST_MODE</span>
                <span className="text-xs font-semibold" style={{ color: status.allowTestMode ? 'var(--warn)' : 'var(--muted)' }}>{status.allowTestMode ? 'true' : 'false'}</span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs" style={{ color: 'var(--muted)' }}>Root CA Tpay</span>
                <span className="text-xs" style={{ color: 'var(--muted)' }}>
                  {status.rootCa === 'env' ? 'z TPAY_ROOT_CA_PEM' : status.rootCa === 'file' ? 'z pliku TPAY_ROOT_CA_FILE' : 'pobierany z oficjalnego adresu Tpay'}
                </span>
              </div>
            </div>

            <div className="flex flex-col gap-1">
              <span className="text-xs font-semibold" style={{ color: 'var(--muted)' }}>Adres powiadomień (wklej w panelu Tpay ▸ Ustawienia ▸ Powiadomienia)</span>
              {status.notificationUrl ? (
                <div className="flex items-center gap-2">
                  <code className="flex-1 min-w-0 text-xs px-2.5 py-2 rounded-[9px] break-all" style={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }}>{status.notificationUrl}</code>
                  <Button size="sm" variant="outline" onClick={() => { void copyUrl() }}>
                    {copied ? <Check size={13} /> : <Copy size={13} />} {copied ? 'Skopiowano' : 'Kopiuj'}
                  </Button>
                </div>
              ) : (
                <span className="text-xs" style={{ color: 'var(--err)' }}>Ustaw API_PUBLIC_URL (adres https API), żeby zobaczyć adres powiadomień.</span>
              )}
            </div>
            {/* ── Stripe: karta dla wszystkich gości, PLN / EUR / USD ── */}
            <div className="flex flex-col gap-3 pt-3" style={{ borderTop: '1px solid var(--border)' }}>
              <p className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Stripe — karta (PLN / EUR / USD, wszyscy goście)</p>
              {!status.stripe ? (
                <p className="text-xs" style={{ color: 'var(--muted)' }}>
                  API działa w wersji sprzed Stripe — zrób Manual Deploy `icpe-api`, żeby zobaczyć stan konfiguracji i adres webhooka.
                </p>
              ) : (
                <>
                  <div className="flex flex-wrap gap-x-6 gap-y-1">
                    <span>Włączony: <strong>{status.stripe.enabled ? 'tak' : 'nie (PAYMENTS_MODE bez „stripe”)'}</strong></span>
                    <span>Środowisko: <strong>{status.stripe.env === 'live' ? 'produkcja (live)' : 'sandbox (test)'}</strong></span>
                    <span>
                      Stan:{' '}
                      <strong style={{ color: status.stripe.ready ? 'var(--ok)' : status.stripe.enabled ? 'var(--err)' : 'var(--muted)' }}>
                        {status.stripe.ready
                          ? 'gotowe — karta dla wszystkich gości w PLN / EUR / USD'
                          : !status.stripe.enabled
                            ? 'goście nie widzą płatności kartą'
                            : status.stripe.missing.length > 0
                              ? `niepełna konfiguracja: brakuje ${status.stripe.missing.join(', ')}`
                              : 'klucz nie pasuje do środowiska'}
                      </strong>
                    </span>
                  </div>

                  {status.stripe.keyModeMatches === false && (
                    <div className="flex items-start gap-2 text-xs px-3 py-2 rounded-[10px]" role="alert" style={{ background: 'var(--err-soft)', color: 'var(--ink)', border: '1px solid var(--err)' }}>
                      <AlertTriangle size={14} style={{ color: 'var(--err)', flexShrink: 0, marginTop: 1 }} />
                      <span>
                        <strong>Klucz nie pasuje do środowiska:</strong>{' '}
                        {status.stripe.env === 'live' ? 'klucz testowy przy STRIPE_ENV=live' : 'klucz produkcyjny przy STRIPE_ENV=test'}.
                        Płatność kartą jest wyłączona, dopóki STRIPE_ENV i STRIPE_SECRET_KEY nie będą z tego samego trybu.
                      </span>
                    </div>
                  )}
                  {status.stripe.testEnvWarning && (
                    <div className="flex items-start gap-2 text-xs px-3 py-2 rounded-[10px]" role="alert" style={{ background: 'var(--err-soft)', color: 'var(--ink)', border: '1px solid var(--err)' }}>
                      <AlertTriangle size={14} style={{ color: 'var(--err)', flexShrink: 0, marginTop: 1 }} />
                      <span>
                        <strong>Stripe działa w środowisku testowym (STRIPE_ENV=test).</strong> Wpłaty kartami testowymi są księgowane
                        (ze znacznikiem TEST) i potwierdzają zgłoszenia, choć żadne pieniądze nie wpływają. Testuj tylko na ukrytym
                        evencie testowym; przed prawdziwymi zapisami przełącz na klucze produkcyjne i STRIPE_ENV=live.
                      </span>
                    </div>
                  )}

                  <div className="flex flex-col gap-1.5">
                    {([['secretKey', 'STRIPE_SECRET_KEY'], ['webhookSecret', 'STRIPE_WEBHOOK_SECRET'], ['apiPublicUrl', 'API_PUBLIC_URL']] as const).map(([k, label]) => (
                      <div key={k} className="flex items-center justify-between gap-3">
                        <span className="font-mono text-xs" style={{ color: 'var(--muted)' }}>{label}</span>
                        {yesNo(status.stripe!.keys[k])}
                      </div>
                    ))}
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs" style={{ color: 'var(--muted)' }}>Rodzaj klucza</span>
                      <span className="text-xs font-semibold" style={{ color: status.stripe.keyKind === 'restricted' ? 'var(--ok)' : status.stripe.keyKind === 'full' ? 'var(--warn)' : 'var(--muted)' }}>
                        {status.stripe.keyKind === 'restricted' ? 'ograniczony (rk_) — zalecany' : status.stripe.keyKind === 'full' ? 'pełny (sk_) — zalecana zamiana na klucz ograniczony' : '—'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-3">
                      <span className="text-xs" style={{ color: 'var(--muted)' }}>Wersja API Stripe</span>
                      <span className="font-mono text-xs" style={{ color: 'var(--muted)' }}>{status.stripe.apiVersion}</span>
                    </div>
                  </div>

                  <div className="flex flex-col gap-1">
                    <span className="text-xs font-semibold" style={{ color: 'var(--muted)' }}>Adres webhooka (Stripe ▸ Workbench ▸ Webhooks ▸ Create an event destination ▸ Endpoint URL)</span>
                    {status.stripe.webhookUrl ? (
                      <div className="flex items-center gap-2">
                        <code className="flex-1 min-w-0 text-xs px-2.5 py-2 rounded-[9px] break-all" style={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }}>{status.stripe.webhookUrl}</code>
                        <Button size="sm" variant="outline" onClick={() => { void copyStripe('url') }}>
                          {copiedStripe === 'url' ? <Check size={13} /> : <Copy size={13} />} {copiedStripe === 'url' ? 'Skopiowano' : 'Kopiuj'}
                        </Button>
                      </div>
                    ) : (
                      <span className="text-xs" style={{ color: 'var(--err)' }}>Ustaw API_PUBLIC_URL (adres https API), żeby zobaczyć adres webhooka.</span>
                    )}
                  </div>
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold" style={{ color: 'var(--muted)' }}>Zdarzenia do zaznaczenia w Stripe (format „Snapshot”, wersja API jak wyżej)</span>
                      <Button size="sm" variant="outline" onClick={() => { void copyStripe('events') }}>
                        {copiedStripe === 'events' ? <Check size={13} /> : <Copy size={13} />} {copiedStripe === 'events' ? 'Skopiowano' : 'Kopiuj listę'}
                      </Button>
                    </div>
                    <code className="text-xs px-2.5 py-2 rounded-[9px] whitespace-pre-wrap break-all" style={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }}>{status.stripe.events.join('\n')}</code>
                    <span className="text-xs" style={{ color: 'var(--faint)' }}>Celowo bez payment_intent.succeeded — wpłatę księguje wyłącznie zakończona sesja Checkout.</span>
                  </div>
                </>
              )}
            </div>

            <p className="text-xs" style={{ color: 'var(--faint)' }}>
              Wartości kluczy ustawiasz wyłącznie na Renderze (icpe-api ▸ Environment). Panel pokazuje tylko, czy są ustawione.
              Zmienna PAYMENTS_MODE to lista: <span className="font-mono">tpay</span>, <span className="font-mono">stripe</span> albo <span className="font-mono">tpay,stripe</span>.
              Zwroty wpłat online (Tpay i Stripe) zleca się w „Płatnościach” (przycisk „Zwróć” przy wpłacie).
            </p>
          </>
        )}
      </div>
    </div>
  )
}
