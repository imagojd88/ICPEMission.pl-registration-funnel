import { useCallback, useEffect, useState } from 'react'
import { HandHeart } from 'lucide-react'
import Button from '@/components/ui/Button'
import { getEventDeclarations, saveEventDeclarations } from '@/lib/api'
import {
  DECLARATION_LANGS, DECLARATION_LIMITS, UIM_OUTREACH_PRESET, declarationOpenForGuest, normalizeDeclarationsConfig,
  type DeclarationDef, type DeclarationLang,
} from '@icpe/shared'

const LANG_LABEL: Record<DeclarationLang, string> = { pl: 'Polski', en: 'English', it: 'Italiano', ko: '한국어', zh: '中文' }
const inputStyle = { background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--ink)' } as const

function newId(items: DeclarationDef[]): string {
  for (let i = 1; ; i++) {
    const id = `deklaracja-${i}`
    if (!items.some((x) => x.id === id)) return id
  }
}

/**
 * „Edytuj event” ▸ „Wydarzenie towarzyszące (deklaracja udziału)”: opcjonalne pole wyboru przy każdym uczestniku
 * (np. „Chcę wziąć udział w akcji ewangelizacyjnej po rekolekcjach”). Niezobowiązujące — bez wpływu na cenę,
 * miejsca, pokoje i harmonogram wpłat. Własny zapis (osobna tabela i trasa API z numerem wersji) — poza cennikiem
 * i poza „Zapisz zmiany”.
 */
export default function DeclarationsSection({ instanceId, locales }: { instanceId: string; locales: string[] }) {
  const [items, setItems] = useState<DeclarationDef[] | null>(null)
  const [rev, setRev] = useState(0)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [lang, setLang] = useState<DeclarationLang>('pl')

  const load = useCallback(() => {
    setError(null)
    setConflict(false)
    getEventDeclarations(instanceId)
      .then((r) => { setItems(r.config.items); setRev(r.rev); setDirty(false) })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [instanceId])
  useEffect(() => { load() }, [load])

  const patch = (idx: number, fn: (d: DeclarationDef) => DeclarationDef) => {
    setItems((prev) => (prev ? prev.map((d, i) => (i === idx ? fn(d) : d)) : prev))
    setDirty(true)
    setNotice(null)
  }

  const insertPreset = () => {
    setItems((prev) => {
      const list = prev ?? []
      const preset = { label: { ...UIM_OUTREACH_PRESET.label }, description: { ...UIM_OUTREACH_PRESET.description } }
      if (list.length === 0) return [{ ...UIM_OUTREACH_PRESET, ...preset }]
      const first = list[0]
      const hasText = Object.keys(first.label ?? {}).length > 0 || Object.keys(first.description ?? {}).length > 0
      if (hasText && !window.confirm('Pierwsza deklaracja ma już treść. Zastąpić etykiety i opisy we wszystkich 5 językach gotowym tekstem o ewangelizacji po United In Mission?')) return list
      return [{ ...first, ...preset }, ...list.slice(1)]
    })
    setDirty(true)
    setNotice('Wstawiono treść w 5 językach. Sprawdź ją, zaznacz „Włączona” i kliknij „Zapisz deklaracje”.')
  }

  async function save() {
    if (!items || busy) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const r = await saveEventDeclarations(instanceId, { rev, config: { version: 1, items } })
      setItems(r.config.items)
      setRev(r.rev)
      setDirty(false)
      const on = r.config.items.filter((d) => d.enabled).length
      setNotice(`Zapisano. ${on > 0 ? `Włączonych deklaracji: ${on} — pole jest już widoczne w formularzu zapisów i na stronach zgłoszeń.` : 'Żadna deklaracja nie jest włączona — formularz wygląda jak dotąd.'}${r.problems?.length ? ` Uwagi: ${r.problems.join(' ')}` : ''}`)
    } catch (e: unknown) {
      if ((e as { status?: number } | null)?.status === 409) setConflict(true)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const problems = items ? normalizeDeclarationsConfig({ items }).problems : []
  const eventLangs = DECLARATION_LANGS.filter((l) => locales.includes(l))

  return (
    <div className="rounded-[15px] border overflow-hidden" style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: '0 2px 12px rgba(0,0,0,0.06)' }}>
      <div className="px-5 py-3 flex items-center gap-2" style={{ borderBottom: '1px solid var(--border)' }}>
        <HandHeart size={16} />
        <p className="font-bold text-sm" style={{ color: 'var(--ink)' }}>Wydarzenie towarzyszące (deklaracja udziału)</p>
      </div>
      <div className="px-5 py-4 flex flex-col gap-4">
        <p className="text-xs" style={{ color: 'var(--muted)' }}>
          Opcjonalne pole wyboru przy każdym uczestniku w formularzu zapisów, np. „Chcę wziąć udział w akcji ewangelizacyjnej po rekolekcjach”.
          To niezobowiązująca deklaracja zainteresowania: nie zmienia ceny, liczby miejsc, pokoi ani harmonogramu wpłat. Gość może ją zmienić
          (albo złożyć później) na swojej stronie zgłoszenia — link jest w mailu potwierdzającym zgłoszenie. Listę chętnych znajdziesz w „Zgłoszenia” ▸ „Deklaracje udziału”.
          Ta sekcja ma własny przycisk zapisu (nie „Zapisz zmiany”).
        </p>
        {error && <p className="text-sm" role="alert" style={{ color: 'var(--err)' }}>{error}</p>}
        {conflict && (
          <div className="flex items-center gap-2 flex-wrap">
            <Button variant="outline" size="sm" onClick={load}>Wczytaj aktualną wersję z serwera</Button>
            <span className="text-xs" style={{ color: 'var(--muted)' }}>Niezapisane zmiany z tej karty przepadną.</span>
          </div>
        )}
        {items === null && !error && <p className="text-sm" style={{ color: 'var(--faint)' }}>Wczytywanie…</p>}
        {items !== null && (
          <>
            <div className="flex items-center gap-1 flex-wrap" role="tablist" aria-label="Język treści">
              {DECLARATION_LANGS.map((l) => {
                const missing = items.filter((d) => d.enabled && !(d.label[l] ?? '').trim()).length
                return (
                  <button
                    key={l}
                    type="button"
                    role="tab"
                    aria-selected={lang === l}
                    onClick={() => setLang(l)}
                    className="text-sm px-3 py-1.5 rounded-[10px] border"
                    style={{
                      background: lang === l ? 'var(--brand-soft)' : 'var(--surface)',
                      borderColor: lang === l ? 'var(--brand)' : 'var(--border)',
                      color: lang === l ? 'var(--brand)' : 'var(--ink)',
                      fontWeight: lang === l ? 600 : 400,
                      cursor: 'pointer',
                    }}
                  >
                    {LANG_LABEL[l]}{!locales.includes(l) ? ' (język wyłączony w evencie)' : missing > 0 ? ` · brak: ${missing}` : ''}
                  </button>
                )
              })}
            </div>

            {items.length === 0 && (
              <p className="text-sm" style={{ color: 'var(--muted)' }}>
                Ten event nie ma żadnej deklaracji — formularz zapisów działa jak dotąd. Kliknij „Wstaw treść…” albo „Dodaj deklarację”.
              </p>
            )}

            {items.map((d, idx) => {
              const missingLangs = eventLangs.filter((l) => !(d.label[l] ?? '').trim())
              const fallback = d.label.en || d.label.pl || ''
              return (
                <div key={d.id} className="flex flex-col gap-3 rounded-[12px] border p-4" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <label className="flex items-center gap-2 text-sm font-medium" style={{ color: 'var(--ink)' }}>
                      <input
                        type="checkbox"
                        className="accent-[var(--brand)] w-4 h-4"
                        checked={d.enabled}
                        onChange={(e) => patch(idx, (x) => ({ ...x, enabled: e.target.checked }))}
                      />
                      Włączona (widoczna w formularzu i na stronie zgłoszenia)
                    </label>
                    <span className="text-xs font-mono" style={{ color: 'var(--faint)' }}>id: {d.id}</span>
                  </div>
                  <label className="flex flex-col gap-1 text-sm" style={{ color: 'var(--ink)' }}>
                    <span className="font-medium">Etykieta pola wyboru — {LANG_LABEL[lang]}</span>
                    <input
                      type="text"
                      className="rounded-[10px] border px-3 py-2 text-sm"
                      style={inputStyle}
                      maxLength={DECLARATION_LIMITS.label}
                      value={d.label[lang] ?? ''}
                      placeholder={lang !== 'pl' && fallback ? `(brak — gość zobaczy: ${fallback})` : 'np. Chcę wziąć udział w akcji ewangelizacyjnej po rekolekcjach (27–29.08)'}
                      onChange={(e) => patch(idx, (x) => ({ ...x, label: { ...x.label, [lang]: e.target.value } }))}
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-sm" style={{ color: 'var(--ink)' }}>
                    <span className="font-medium">Krótki opis pod polem — {LANG_LABEL[lang]}</span>
                    <textarea
                      className="rounded-[10px] border px-3 py-2 text-sm"
                      style={inputStyle}
                      rows={3}
                      maxLength={DECLARATION_LIMITS.description}
                      value={d.description?.[lang] ?? ''}
                      placeholder="np. termin i miejsce, „Szczegóły podamy wkrótce. Deklaracja jest niezobowiązująca i możesz ją zmienić.”"
                      onChange={(e) => patch(idx, (x) => ({ ...x, description: { ...(x.description ?? {}), [lang]: e.target.value } }))}
                    />
                  </label>
                  <div className="flex items-end gap-3 flex-wrap">
                    <label className="flex flex-col gap-1 text-sm" style={{ color: 'var(--ink)' }}>
                      <span className="font-medium">Gość może sam zmieniać do (włącznie)</span>
                      <input
                        type="date"
                        className="rounded-[10px] border px-3 py-2 text-sm"
                        style={inputStyle}
                        value={d.changeUntil ?? ''}
                        onChange={(e) => patch(idx, (x) => {
                          const { changeUntil: _drop, ...rest } = x
                          void _drop
                          return e.target.value ? { ...rest, changeUntil: e.target.value } : rest
                        })}
                      />
                    </label>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        if (!window.confirm('Usunąć tę deklarację z listy? Zniknie z formularza i ze stron zgłoszeń po zapisie. Zapisane odpowiedzi uczestników zostają w bazie i wrócą, jeśli dodasz deklarację o tym samym identyfikatorze.')) return
                        setItems((prev) => (prev ? prev.filter((_, i) => i !== idx) : prev))
                        setDirty(true)
                      }}
                    >
                      Usuń deklarację
                    </Button>
                  </div>
                  <p className="text-xs" style={{ color: 'var(--faint)' }}>
                    {d.changeUntil
                      ? declarationOpenForGuest(d)
                        ? `Do ${d.changeUntil} (czas polski) gość zmienia deklarację sam; potem widzi ją tylko do odczytu, a zmienić może administrator w „Edytuj zgłoszenie”. Po terminie pole znika też z formularza nowych zapisów.`
                        : `Termin ${d.changeUntil} minął: goście widzą deklarację tylko do odczytu, a w formularzu nowych zapisów pola nie ma. Zmienić może administrator w „Edytuj zgłoszenie”.`
                      : 'Bez terminu: gość może zmieniać deklarację przez cały czas (dopóki zgłoszenie nie jest anulowane).'}
                  </p>
                  {d.enabled && missingLangs.length > 0 && (
                    <p className="text-xs" style={{ color: 'var(--warn)' }}>
                      Brak etykiety w językach eventu: {missingLangs.map((l) => LANG_LABEL[l]).join(', ')} — goście w tych językach zobaczą wersję angielską, a gdy jej nie ma — polską.
                    </p>
                  )}
                </div>
              )
            })}

            {problems.length > 0 && (
              <ul className="text-xs list-disc pl-5" style={{ color: 'var(--warn)' }}>
                {problems.map((p) => <li key={p}>{p}</li>)}
              </ul>
            )}

            <div className="flex items-center gap-2 flex-wrap">
              <Button variant="outline" size="sm" onClick={insertPreset}>Wstaw treść: ewangelizacja po United In Mission (27–29.08.2027)</Button>
              {items.length < DECLARATION_LIMITS.items && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => { setItems((prev) => [...(prev ?? []), { id: newId(prev ?? []), enabled: false, label: {} }]); setDirty(true) }}
                >
                  Dodaj deklarację
                </Button>
              )}
            </div>

            <div className="flex items-center gap-3 flex-wrap">
              <Button onClick={() => { void save() }} disabled={busy || !dirty}>{busy ? 'Zapisywanie…' : 'Zapisz deklaracje'}</Button>
              {dirty && <span className="text-xs" style={{ color: 'var(--warn)' }}>Niezapisane zmiany w tej sekcji.</span>}
            </div>
            {notice && <p className="text-sm" role="status" style={{ color: 'var(--ok)' }}>{notice}</p>}
          </>
        )}
      </div>
    </div>
  )
}
