import { useCallback, useEffect, useState } from 'react'
import { Scale, RefreshCw, ExternalLink } from 'lucide-react'
import {
  emptyLegalLinks, isLegalUrl, LEGAL_LINK_KINDS, LEGAL_LINK_LANGS,
  type LegalLinkKind, type LegalLinkLang, type LegalLinks,
} from '@icpe/shared'
import Button from '@/components/ui/Button'
import { getAdminLegalLinks, saveAdminLegalLinks } from '@/lib/legalLinks'

/**
 * Ustawienia ▸ „Dokumenty: polityka prywatności / RODO i regulamin”.
 * Tu wpisuje się wyłącznie ADRESY stron z dokumentami (https://…) — treść dokumentów leży poza systemem.
 * Formularz zapisu linkuje do nich w kroku zgód (nowa karta). Puste pole = zgoda zwykłym tekstem, bez linku.
 */

const KIND_LABEL: Record<LegalLinkKind, string> = {
  privacy: 'Adres polityki prywatności / RODO',
  terms: 'Adres regulaminu',
}
const LANG_LABEL: Record<LegalLinkLang, string> = { pl: 'PL', en: 'EN', it: 'IT', ko: 'KO', zh: 'ZH' }

export default function LegalLinksSettings() {
  const [links, setLinks] = useState<LegalLinks>(emptyLegalLinks())
  const [loaded, setLoaded] = useState(false)
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setLinks(await getAdminLegalLinks())
      setLoaded(true)
      setDirty(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Błąd')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  function setUrl(kind: LegalLinkKind, lang: LegalLinkLang, value: string) {
    setLinks((prev) => ({ ...prev, [kind]: { ...prev[kind], [lang]: value } }))
    setDirty(true)
    setInfo(null)
  }

  const bad = LEGAL_LINK_KINDS.flatMap((k) =>
    LEGAL_LINK_LANGS.filter((l) => {
      const v = (links[k][l] ?? '').trim()
      return v !== '' && !isLegalUrl(v)
    }).map((l) => `${k}:${l}`),
  )

  async function save() {
    setSaving(true)
    setError(null)
    setInfo(null)
    try {
      const r = await saveAdminLegalLinks(links)
      setLinks(r.links)
      setDirty(false)
      setInfo(r.notes.length ? `Zapisano. Uwagi: ${r.notes.join(' ')}` : 'Zapisano. Formularze pokażą nowe adresy w ciągu minuty.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Błąd zapisu')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div id="dokumenty" className="rounded-[15px] border overflow-hidden" style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: '0 2px 12px rgba(0,0,0,0.06)' }}>
      <div className="px-5 py-3 flex items-center justify-between gap-3" style={{ borderBottom: '1px solid var(--border)' }}>
        <p className="font-bold text-sm flex items-center gap-2" style={{ color: 'var(--ink)' }}><Scale size={16} /> Dokumenty: polityka prywatności / RODO i regulamin</p>
        <Button size="sm" variant="ghost" onClick={() => { void load() }} disabled={loading || saving}>
          <RefreshCw size={13} /> Odśwież
        </Button>
      </div>
      <div className="px-5 py-4 flex flex-col gap-4 text-sm" style={{ color: 'var(--ink)' }}>
        <p className="text-xs" style={{ color: 'var(--muted)' }}>
          Wpisz adresy stron z dokumentami (pełny adres zaczynający się od <strong>https://</strong>). W kroku zgód formularza zapisu
          słowa „RODO” i „regulamin” staną się linkami otwieranymi w nowej karcie. Wystarczy wersja polska — gość innego języka
          dostanie adres swojego języka, a gdy go nie ma: angielski, potem polski. <strong>Puste pola = zgody bez linku</strong> (zwykły tekst).
          System nie przechowuje treści dokumentów.
        </p>
        {error && <p className="text-xs font-medium" style={{ color: 'var(--err)' }}>{error}</p>}
        {LEGAL_LINK_KINDS.map((kind) => (
          <fieldset key={kind} className="flex flex-col gap-2" disabled={!loaded || saving}>
            <legend className="text-sm font-semibold mb-1" style={{ color: 'var(--ink)' }}>{KIND_LABEL[kind]}</legend>
            {LEGAL_LINK_LANGS.map((lang) => {
              const v = links[kind][lang] ?? ''
              const invalid = v.trim() !== '' && !isLegalUrl(v)
              return (
                <label key={lang} className="flex items-center gap-2">
                  <span className="text-xs font-semibold shrink-0" style={{ width: 26, color: 'var(--muted)' }}>{LANG_LABEL[lang]}</span>
                  <input
                    type="url"
                    inputMode="url"
                    value={v}
                    onChange={(e) => setUrl(kind, lang, e.target.value)}
                    placeholder={lang === 'pl' ? 'https://…' : 'https://… (opcjonalnie)'}
                    aria-label={`${KIND_LABEL[kind]} — ${LANG_LABEL[lang]}`}
                    aria-invalid={invalid}
                    className="flex-1 min-w-0 rounded-[10px] px-3 py-2 text-sm outline-none"
                    style={{ background: 'var(--surface-2)', border: `1px solid ${invalid ? 'var(--err)' : 'var(--border)'}`, color: 'var(--ink)' }}
                  />
                  {isLegalUrl(v) && (
                    <a href={v.trim()} target="_blank" rel="noopener noreferrer" title="Otwórz w nowej karcie" style={{ color: 'var(--brand)' }}>
                      <ExternalLink size={15} />
                    </a>
                  )}
                </label>
              )
            })}
          </fieldset>
        ))}
        {bad.length > 0 && (
          <p className="text-xs font-medium" style={{ color: 'var(--err)' }}>
            Adres musi być pełny i zaczynać się od https:// (zaznaczone pola).
          </p>
        )}
        {info && <p className="text-xs font-medium" style={{ color: 'var(--ok)' }}>{info}</p>}
        <div>
          <Button size="sm" onClick={() => { void save() }} disabled={!loaded || saving || !dirty || bad.length > 0}>
            {saving ? 'Zapisywanie…' : 'Zapisz adresy'}
          </Button>
        </div>
      </div>
    </div>
  )
}
