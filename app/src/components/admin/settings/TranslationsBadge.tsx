import { useEffect, useState } from 'react'
import { Languages } from 'lucide-react'
import { getTranslationsBadge } from '@/lib/translationsApi'

export const TRANSLATIONS_HASH = '#tlumaczenia'
/** Zdarzenie: sekcja „Tłumaczenia” zmieniła liczbę czekających tur (znacznik odświeża się od razu). */
export const TRANSLATIONS_CHANGED_EVENT = 'icpe-translations-changed'

/**
 * Znacznik na górze panelu: „Tłumaczenia: N tur czeka na wdrożenie” (tylko gdy N > 0).
 * Kliknięcie otwiera Ustawienia ▸ „Tłumaczenia — poprawki od tłumaczy”. Błąd odczytu = brak znacznika.
 */
export default function TranslationsBadge({ onOpen }: { onOpen: () => void }) {
  const [waiting, setWaiting] = useState(0)
  useEffect(() => {
    let alive = true
    const load = () => { getTranslationsBadge().then((r) => { if (alive) setWaiting(Number(r.waiting) || 0) }).catch(() => undefined) }
    load()
    const h = window.setInterval(load, 5 * 60 * 1000)
    const onChange = (e: Event) => { const n = (e as CustomEvent<number>).detail; if (typeof n === 'number') setWaiting(n); else load() }
    window.addEventListener(TRANSLATIONS_CHANGED_EVENT, onChange)
    return () => { alive = false; window.clearInterval(h); window.removeEventListener(TRANSLATIONS_CHANGED_EVENT, onChange) }
  }, [])
  if (waiting <= 0) return null
  const word = waiting === 1 ? 'tura czeka' : waiting % 10 >= 2 && waiting % 10 <= 4 && !(waiting % 100 >= 12 && waiting % 100 <= 14) ? 'tury czekają' : 'tur czeka'
  return (
    <button
      type="button"
      data-testid="translations-badge"
      onClick={onOpen}
      className="flex items-center gap-2 px-6 py-2 text-sm text-left w-full"
      style={{ background: 'var(--brand-soft)', color: 'var(--ink)', borderBottom: '1px solid var(--border)', cursor: 'pointer' }}
    >
      <Languages size={15} style={{ color: 'var(--brand)' }} />
      <span><strong>Tłumaczenia: {waiting} {word} na wdrożenie</strong> — otwórz Ustawienia ▸ „Tłumaczenia — poprawki od tłumaczy”</span>
    </button>
  )
}
