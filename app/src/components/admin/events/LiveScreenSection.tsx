import { useCallback, useEffect, useState } from 'react'
import { MonitorPlay } from 'lucide-react'
import Button from '@/components/ui/Button'
import ConfirmDialog from '@/components/admin/ConfirmDialog'
import { getLiveScreenSettings, rotateLiveScreenKey, updateLiveScreenSettings, type LiveScreenSettings } from '@/lib/api'
import type { LivePrivacy } from '@icpe/shared'

const PRIVACY: Array<{ value: LivePrivacy; label: string; hint: string }> = [
  { value: 'name', label: 'Imię i pierwsza litera nazwiska + kraj', hint: 'np. „Anna K. · Polska · 2 osoby”' },
  { value: 'country', label: 'Tylko kraj', hint: 'np. „Włochy · 2 osoby” — bez imion' },
  { value: 'off', label: 'Lista wyłączona', hint: 'same liczniki i kod QR' },
]

/**
 * „Edytuj event” ▸ „Ekran na żywo”: strona pokazowa na rzutnik (`/live/<slug>?k=<klucz>`).
 * Ustawienia zapisują się OD RAZU (osobna trasa API) — niezależnie od „Zapisz zmiany” i od cennika.
 */
export default function LiveScreenSection({ instanceId, slug }: { instanceId: string; slug: string }) {
  const [s, setS] = useState<LiveScreenSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const [askRotate, setAskRotate] = useState(false)
  const [lang, setLang] = useState<'en' | 'pl'>('en')
  const [theme, setTheme] = useState<'dark' | 'light'>('dark')

  const load = useCallback(() => {
    setError(null)
    getLiveScreenSettings(instanceId)
      .then(setS)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [instanceId])
  useEffect(() => { load() }, [load])

  async function run(fn: () => Promise<LiveScreenSettings>) {
    setBusy(true)
    setError(null)
    try {
      setS(await fn())
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const base = `${window.location.origin}/live/${encodeURIComponent(s?.slug || slug)}`
  const extra = `${lang === 'pl' ? '&lang=pl' : ''}${theme === 'light' ? '&theme=light' : ''}`
  const link = (view: 'full' | 'compact') => (s?.key ? `${base}?k=${s.key}&view=${view}${extra}` : '')
  const demoLink = (view: 'full' | 'compact') => `${base}?demo=1&view=${view}${extra}`
  const copy = (id: string, text: string) => {
    void navigator.clipboard?.writeText(text).then(() => { setCopied(id); setTimeout(() => setCopied(null), 1500) }).catch(() => setError('Nie udało się skopiować — zaznacz i skopiuj link ręcznie.'))
  }
  const active = !!s?.enabled && !!s?.key

  return (
    <div className="rounded-[15px] border overflow-hidden" style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: '0 2px 12px rgba(0,0,0,0.06)' }}>
      <div className="px-5 py-3 flex items-center gap-2" style={{ borderBottom: '1px solid var(--border)' }}>
        <MonitorPlay size={16} />
        <p className="font-bold text-sm" style={{ color: 'var(--ink)' }}>Ekran na żywo</p>
      </div>
      <div className="px-5 py-4 flex flex-col gap-4">
        <p className="text-xs" style={{ color: 'var(--muted)' }}>
          Strona do pokazania na rzutniku albo w okienku obok prezentacji: zajęte miejsca / limit, pasek zapełnienia, dostępność pokoi z limitem,
          ostatnie zgłoszenia i kod QR do zapisu. Pokazuje wyłącznie prawdziwe dane tego eventu, odświeża się sama co kilka sekund.
          Działa bez logowania, ale tylko z tajnym kluczem z linku. Zmiany w tej sekcji zapisują się od razu (bez „Zapisz zmiany”).
        </p>
        {error && <p className="text-sm" role="alert" style={{ color: 'var(--err)' }}>{error}</p>}
        {s === null && !error && <p className="text-sm" style={{ color: 'var(--faint)' }}>Wczytywanie…</p>}
        {s !== null && (
          <>
            <label className="flex items-center gap-2 text-sm font-medium" style={{ color: 'var(--ink)' }}>
              <input
                type="checkbox"
                className="accent-[var(--brand)] w-4 h-4"
                checked={s.enabled}
                disabled={busy}
                onChange={(e) => { void run(() => updateLiveScreenSettings(instanceId, { enabled: e.target.checked })) }}
              />
              Ekran na żywo włączony
            </label>
            {!s.enabled && (
              <p className="text-xs" style={{ color: 'var(--faint)' }}>
                Wyłączony: link z kluczem nie działa (strona pokazuje „This screen is not available”). Klucz zostaje — po ponownym włączeniu ten sam link znów działa.
              </p>
            )}

            <div className="flex flex-col gap-2">
              <p className="text-sm font-medium" style={{ color: 'var(--ink)' }}>Co widzi publiczność na liście zgłoszeń</p>
              {PRIVACY.map((p) => (
                <label key={p.value} className="flex items-start gap-2 text-sm" style={{ color: 'var(--ink)' }}>
                  <input
                    type="radio"
                    name={`live-privacy-${instanceId}`}
                    className="accent-[var(--brand)] mt-1"
                    checked={s.privacy === p.value}
                    disabled={busy}
                    onChange={() => { void run(() => updateLiveScreenSettings(instanceId, { privacy: p.value })) }}
                  />
                  <span>{p.label} <span style={{ color: 'var(--faint)' }}>— {p.hint}</span></span>
                </label>
              ))}
              <p className="text-xs" style={{ color: 'var(--faint)' }}>
                Na żadnym poziomie ekran nie pokazuje pełnego nazwiska, e-maila, telefonu, kwot, diet ani wieku dzieci — serwer w ogóle nie wysyła tych danych.
              </p>
            </div>

            <div className="flex items-center gap-4 flex-wrap text-sm" style={{ color: 'var(--ink)' }}>
              <label className="flex items-center gap-2">Język ekranu
                <select value={lang} onChange={(e) => setLang(e.target.value === 'pl' ? 'pl' : 'en')} className="rounded-[8px] border px-2 py-1" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                  <option value="en">English</option>
                  <option value="pl">polski</option>
                </select>
              </label>
              <label className="flex items-center gap-2">Motyw
                <select value={theme} onChange={(e) => setTheme(e.target.value === 'light' ? 'light' : 'dark')} className="rounded-[8px] border px-2 py-1" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
                  <option value="dark">ciemny</option>
                  <option value="light">jasny</option>
                </select>
              </label>
            </div>

            {active ? (
              <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <Button variant="outline" onClick={() => copy('full', link('full'))}>{copied === 'full' ? 'Skopiowano' : 'Skopiuj link (pełny ekran)'}</Button>
                  <Button variant="outline" onClick={() => copy('compact', link('compact'))}>{copied === 'compact' ? 'Skopiowano' : 'Skopiuj link (okienko)'}</Button>
                  <a className="text-sm underline" style={{ color: 'var(--brand)' }} href={link('full')} target="_blank" rel="noopener noreferrer">Otwórz pełny ekran</a>
                  <a className="text-sm underline" style={{ color: 'var(--brand)' }} href={link('compact')} target="_blank" rel="noopener noreferrer">Otwórz okienko</a>
                </div>
                <code className="text-xs px-2 py-1 rounded break-all" style={{ background: 'var(--surface-2)', border: '1px solid var(--border)', color: 'var(--muted)' }}>{link('full')}</code>
                <p className="text-xs" style={{ color: 'var(--warn)' }}>
                  Link zawiera tajny klucz — kto go ma, widzi ekran. Nie wklejaj go do prezentacji ani na czat. Kod QR na ekranie prowadzi do zapisu (/r/…), nie do tego linku.
                </p>
              </div>
            ) : (
              <p className="text-sm" style={{ color: 'var(--muted)' }}>Zaznacz „Ekran na żywo włączony”, żeby dostać link.</p>
            )}

            <div className="flex items-center gap-3 flex-wrap">
              <Button variant="outline" disabled={busy} onClick={() => setAskRotate(true)}>Wygeneruj nowy klucz</Button>
              <span className="text-xs" style={{ color: 'var(--faint)' }}>Stary link przestaje działać od razu.</span>
            </div>

            <div className="flex flex-col gap-1 px-3 py-3 rounded-[10px]" style={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
              <p className="text-sm font-medium" style={{ color: 'var(--ink)' }}>Próba przed wydarzeniem — tryb demo</p>
              <p className="text-xs" style={{ color: 'var(--faint)' }}>
                Dane przykładowe tworzone w przeglądarce, z dużym napisem „DEMO”, którego nie da się wyłączyć. Nie pyta serwera o dane eventu i działa także przy wyłączonym ekranie.
              </p>
              <div className="flex items-center gap-3 flex-wrap text-sm">
                <a className="underline" style={{ color: 'var(--brand)' }} href={demoLink('full')} target="_blank" rel="noopener noreferrer">Demo — pełny ekran</a>
                <a className="underline" style={{ color: 'var(--brand)' }} href={demoLink('compact')} target="_blank" rel="noopener noreferrer">Demo — okienko</a>
                <a className="underline" style={{ color: 'var(--brand)' }} href={`${demoLink('full')}&scene=before`} target="_blank" rel="noopener noreferrer">Demo — odliczanie do startu</a>
                <a className="underline" style={{ color: 'var(--brand)' }} href={`${demoLink('full')}&scene=full`} target="_blank" rel="noopener noreferrer">Demo — limit osiągnięty</a>
              </div>
            </div>
          </>
        )}
      </div>
      {askRotate && (
        <ConfirmDialog
          title="Wygenerować nowy klucz?"
          confirmLabel="Wygeneruj nowy klucz"
          onConfirm={() => { setAskRotate(false); void run(() => rotateLiveScreenKey(instanceId)) }}
          onClose={() => setAskRotate(false)}
        >
          Dotychczasowy link do ekranu na żywo przestanie działać od razu. Otwarte okna z ekranem pokażą „This screen is not available” — trzeba będzie otworzyć nowy link.
        </ConfirmDialog>
      )}
    </div>
  )
}
