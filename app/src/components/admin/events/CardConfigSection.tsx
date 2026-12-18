import { useCallback, useEffect, useState } from 'react'
import { IdCard } from 'lucide-react'
import Button from '@/components/ui/Button'
import { getCardConfig, saveCardConfig } from '@/lib/cardApi'
import { CARD_LANGS, UIM_CARD_PRESET, emptyCardConfig, normalizeCardConfig, type CardConfig, type CardLang, type PassportField } from '@icpe/shared'

const LANG_LABEL: Record<CardLang, string> = { pl: 'Polski', en: 'English', it: 'Italiano', ko: '한국어', zh: '中文' }
const inputStyle = { background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--ink)' } as const
const inputCls = 'rounded-[10px] border px-3 py-2 text-sm'
const FIELD_LABEL: Record<PassportField, string> = {
  number: 'Numer (zawsze)',
  issuingCountry: 'Kraj wydania',
  expiresOn: 'Data ważności',
  nameAsInDoc: 'Imię i nazwisko jak w paszporcie',
  birthDate: 'Data urodzenia',
}

function Check({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--ink)', opacity: disabled ? 0.6 : 1 }}>
      <input type="checkbox" className="accent-[var(--brand)] w-4 h-4" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )
}

/**
 * „Edytuj event” ▸ „Karta uczestnika” (docs/24): podróż i prośba o transport, paszport obcokrajowców, akceptacja diet,
 * publikacja pokoi, wiadomości. Własny zapis z numerem wersji (osobna tabela) — poza cennikiem i „Zapisz zmiany”.
 */
export default function CardConfigSection({ instanceId }: { instanceId: string }) {
  const [cfg, setCfg] = useState<CardConfig | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [rev, setRev] = useState(0)
  const [keyOk, setKeyOk] = useState(true)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [lang, setLang] = useState<CardLang>('pl')

  const load = useCallback(() => {
    setError(null)
    setConflict(false)
    getCardConfig(instanceId)
      .then((r) => { setCfg(r.config); setEnabled(r.enabled); setRev(r.rev); setKeyOk(r.passportsAvailable); setDirty(false) })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [instanceId])
  useEffect(() => { load() }, [load])

  const set = (fn: (c: CardConfig) => CardConfig) => {
    setCfg((c) => (c ? fn(c) : c))
    setDirty(true)
    setNotice(null)
  }

  async function save() {
    if (!cfg || busy) return
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const r = await saveCardConfig(instanceId, { rev, enabled, config: cfg })
      setCfg(r.config)
      setEnabled(r.enabled)
      setRev(r.rev)
      setKeyOk(r.passportsAvailable)
      setDirty(false)
      setNotice(`Zapisano. ${r.enabled ? 'Karta jest widoczna dla gości na stronie zgłoszenia (link z maila potwierdzającego).' : 'Karta jest wyłączona — goście jej nie widzą.'}${r.problems?.length ? ` Uwagi: ${r.problems.join(' ')}` : ''}`)
    } catch (e: unknown) {
      if ((e as { status?: number } | null)?.status === 409) setConflict(true)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const problems = cfg ? normalizeCardConfig(cfg).problems : []

  return (
    <div className="rounded-[15px] border overflow-hidden" style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: '0 2px 12px rgba(0,0,0,0.06)' }}>
      <div className="px-5 py-3 flex items-center gap-2" style={{ borderBottom: '1px solid var(--border)' }}>
        <IdCard size={16} />
        <p className="font-bold text-sm" style={{ color: 'var(--ink)' }}>Karta uczestnika</p>
      </div>
      <div className="px-5 py-4 flex flex-col gap-4">
        <p className="text-xs" style={{ color: 'var(--muted)' }}>
          Karta pojawia się na stronie zgłoszenia gościa (link z maila potwierdzającego). Gość uzupełnia przyjazd i wyjazd, może poprosić o transport
          z lotniska, a goście z zagranicy podają obywatelstwo i dane paszportu. Termin jest umowny — po nim edycja nadal działa.
          Przegląd kart, diety do akceptacji i przyjazdy: „Zgłoszenia” ▸ „Karty uczestników”. Ta sekcja ma własny przycisk zapisu.
        </p>
        {error && <p className="text-sm" role="alert" style={{ color: 'var(--err)' }}>{error}</p>}
        {conflict && <Button variant="outline" size="sm" onClick={load}>Wczytaj aktualną wersję z serwera</Button>}
        {cfg === null && !error && <p className="text-sm" style={{ color: 'var(--faint)' }}>Wczytywanie…</p>}
        {cfg && (
          <>
            <Check label="Karta włączona (widoczna dla gości)" checked={enabled} onChange={(v) => { setEnabled(v); setDirty(true) }} />
            <div className="flex items-end gap-3 flex-wrap">
              <label className="flex flex-col gap-1 text-sm" style={{ color: 'var(--ink)' }}>
                <span className="font-medium">Termin uzupełnienia (umowny)</span>
                <input type="date" className={inputCls} style={inputStyle} value={cfg.dueDate ?? ''} onChange={(e) => set((c) => ({ ...c, dueDate: e.target.value || undefined }))} />
              </label>
              <Button variant="outline" size="sm" onClick={() => {
                if (dirty || enabled || cfg.travel.enabled || cfg.documents.enabled) {
                  if (!window.confirm('Zastąpić bieżące ustawienia karty gotowymi ustawieniami United In Mission (termin 31.07.2027, lotniska KRK i KTW, prośba o transport, paszport obcokrajowców, akceptacja diet)?')) return
                }
                setCfg(normalizeCardConfig(UIM_CARD_PRESET).config)
                setDirty(true)
                setNotice('Wstawiono ustawienia United In Mission. Sprawdź je, zaznacz „Karta włączona” i kliknij „Zapisz kartę”.')
              }}>
                Wstaw ustawienia: United In Mission
              </Button>
            </div>

            <fieldset className="flex flex-col gap-2 rounded-[12px] border p-4" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
              <legend className="text-sm font-semibold px-1" style={{ color: 'var(--ink)' }}>Podróż</legend>
              <Check label="Sekcja „Podróż” (przyjazd i wyjazd)" checked={cfg.travel.enabled} onChange={(v) => set((c) => ({ ...c, travel: { ...c.travel, enabled: v, required: v ? (c.travel.required === 'none' ? 'both' : c.travel.required) : 'none' } }))} />
              {cfg.travel.enabled && (
                <>
                  <label className="flex flex-col gap-1 text-sm" style={{ color: 'var(--ink)' }}>
                    <span>Wymagane do kompletności</span>
                    <select className={inputCls} style={inputStyle} value={cfg.travel.required} onChange={(e) => set((c) => ({ ...c, travel: { ...c.travel, required: e.target.value as CardConfig['travel']['required'] } }))}>
                      <option value="both">przyjazd i wyjazd</option>
                      <option value="arrival">tylko przyjazd</option>
                      <option value="none">nic (dobrowolnie)</option>
                    </select>
                  </label>
                  <span className="text-sm font-medium" style={{ color: 'var(--ink)' }}>Lotniska na liście (kod IATA + nazwa w języku {LANG_LABEL[lang]})</span>
                  {cfg.travel.airports.map((a, i) => (
                    <div key={i} className="flex gap-2 items-center">
                      <input className={`${inputCls} w-20 font-mono`} style={inputStyle} maxLength={3} value={a.code} onChange={(e) => set((c) => ({ ...c, travel: { ...c.travel, airports: c.travel.airports.map((x, j) => (j === i ? { ...x, code: e.target.value.toUpperCase() } : x)) } }))} />
                      <input className={`${inputCls} flex-1`} style={inputStyle} value={a.label[lang] ?? ''} placeholder={a.label.en || a.label.pl || ''} onChange={(e) => set((c) => ({ ...c, travel: { ...c.travel, airports: c.travel.airports.map((x, j) => (j === i ? { ...x, label: { ...x.label, [lang]: e.target.value } } : x)) } }))} />
                      <Button variant="ghost" size="sm" onClick={() => set((c) => ({ ...c, travel: { ...c.travel, airports: c.travel.airports.filter((_, j) => j !== i) } }))}>Usuń</Button>
                    </div>
                  ))}
                  <Button variant="outline" size="sm" className="self-start" onClick={() => set((c) => ({ ...c, travel: { ...c.travel, airports: [...c.travel.airports, { code: '', label: {} }] } }))}>Dodaj lotnisko</Button>
                  <Check label="Prośba „Please arrange my airport transport” (zbieramy chętnych)" checked={cfg.travel.transportHelp.enabled} onChange={(v) => set((c) => ({ ...c, travel: { ...c.travel, transportHelp: { ...c.travel.transportHelp, enabled: v } } }))} />
                  {cfg.travel.transportHelp.enabled && (
                    <label className="flex flex-col gap-1 text-sm" style={{ color: 'var(--ink)' }}>
                      <span>Link afiliacyjny serwisu partnerskiego (opcjonalnie, https://…; można użyć {'{airport} {date} {time} {persons}'})</span>
                      <input className={inputCls} style={inputStyle} value={cfg.travel.transportHelp.partnerUrl ?? ''} placeholder="puste = tylko zbieramy prośby" onChange={(e) => set((c) => ({ ...c, travel: { ...c.travel, transportHelp: { ...c.travel.transportHelp, partnerUrl: e.target.value.trim() || undefined } } }))} />
                    </label>
                  )}
                </>
              )}
            </fieldset>

            <fieldset className="flex flex-col gap-2 rounded-[12px] border p-4" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
              <legend className="text-sm font-semibold px-1" style={{ color: 'var(--ink)' }}>Paszport (tylko obcokrajowcy)</legend>
              {!keyOk && (
                <p className="text-xs" style={{ color: 'var(--err)' }}>
                  Na serwerze nie ma klucza szyfrującego (zmienna CARD_DATA_KEY na Render) — goście nie zapiszą paszportu, dopóki go nie ustawisz.
                </p>
              )}
              <Check label="Sekcja paszportu (obywatelstwo przy każdej osobie; paszport tylko przy obywatelstwie innym niż polskie)" checked={cfg.documents.enabled} onChange={(v) => set((c) => ({ ...c, documents: { ...c.documents, enabled: v } }))} />
              {cfg.documents.enabled && (
                <>
                  <Check label="Paszport wymagany do kompletności karty" checked={cfg.documents.required} onChange={(v) => set((c) => ({ ...c, documents: { ...c.documents, required: v } }))} />
                  <span className="text-sm font-medium" style={{ color: 'var(--ink)' }}>Zbierane pola</span>
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {(Object.keys(FIELD_LABEL) as PassportField[]).map((f) => (
                      <Check key={f} label={FIELD_LABEL[f]} disabled={f === 'number'} checked={cfg.documents.fields.includes(f)} onChange={(v) => set((c) => ({ ...c, documents: { ...c.documents, fields: v ? [...c.documents.fields, f] : c.documents.fields.filter((x) => x !== f) } }))} />
                    ))}
                  </div>
                  <label className="flex flex-col gap-1 text-sm" style={{ color: 'var(--ink)' }}>
                    <span>Po co zbieramy — tekst dla gościa ({LANG_LABEL[lang]})</span>
                    <textarea className={inputCls} style={inputStyle} rows={3} value={cfg.documents.purpose[lang] ?? ''} onChange={(e) => set((c) => ({ ...c, documents: { ...c.documents, purpose: { ...c.documents.purpose, [lang]: e.target.value } } }))} />
                  </label>
                  <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>
                    Usuń paszporty po
                    <input type="number" min={0} max={365} className={`${inputCls} w-20`} style={inputStyle} value={cfg.documents.retentionDaysAfterEvent} onChange={(e) => set((c) => ({ ...c, documents: { ...c.documents, retentionDaysAfterEvent: Math.max(0, Math.min(365, parseInt(e.target.value) || 0)) } }))} />
                    dniach od końca wydarzenia
                  </label>
                </>
              )}
            </fieldset>

            <fieldset className="flex flex-col gap-2 rounded-[12px] border p-4" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
              <legend className="text-sm font-semibold px-1" style={{ color: 'var(--ink)' }}>Diety, pokoje, wiadomości</legend>
              <Check label="Akceptacja diet przez organizatora (gość widzi status: czeka / potwierdzona / prośba o kontakt)" checked={cfg.diets.review} onChange={(v) => set((c) => ({ ...c, diets: { ...c.diets, review: v } }))} />
              <label className="flex items-center gap-2 text-sm flex-wrap" style={{ color: 'var(--ink)' }}>
                Pokaż gościom przydzielony pokój od
                <input type="date" className={inputCls} style={inputStyle} value={cfg.room.showToGuestFrom ?? ''} onChange={(e) => set((c) => ({ ...c, room: { ...c.room, showToGuestFrom: e.target.value || undefined } }))} />
                <span className="text-xs" style={{ color: 'var(--muted)' }}>(puste = ukryty)</span>
              </label>
              <Check label="Wiadomości organizatora na karcie gościa" checked={cfg.notes.enabled} onChange={(v) => set((c) => ({ ...c, notes: { enabled: v } }))} />
            </fieldset>

            <div className="flex items-center gap-1 flex-wrap" role="tablist" aria-label="Język tekstów">
              <span className="text-xs mr-1" style={{ color: 'var(--muted)' }}>Język tekstów:</span>
              {CARD_LANGS.map((l) => (
                <button key={l} type="button" onClick={() => setLang(l)} className="text-xs px-2.5 py-1 rounded-[8px] border" style={{ background: lang === l ? 'var(--brand-soft)' : 'var(--surface)', borderColor: lang === l ? 'var(--brand)' : 'var(--border)', color: lang === l ? 'var(--brand)' : 'var(--ink)', cursor: 'pointer' }}>
                  {LANG_LABEL[l]}
                </button>
              ))}
            </div>

            {problems.length > 0 && (
              <ul className="text-xs list-disc pl-5" style={{ color: 'var(--warn)' }}>
                {problems.map((p) => <li key={p}>{p}</li>)}
              </ul>
            )}
            <div className="flex items-center gap-3 flex-wrap">
              <Button onClick={() => { void save() }} disabled={busy || !dirty}>{busy ? 'Zapisywanie…' : 'Zapisz kartę'}</Button>
              {dirty && <span className="text-xs" style={{ color: 'var(--warn)' }}>Niezapisane zmiany w tej sekcji.</span>}
              <Button variant="ghost" size="sm" onClick={() => { setCfg(emptyCardConfig()); setEnabled(false); setDirty(true) }}>Wyczyść ustawienia</Button>
            </div>
            {notice && <p className="text-sm" role="status" style={{ color: 'var(--ok)' }}>{notice}</p>}
          </>
        )}
      </div>
    </div>
  )
}
