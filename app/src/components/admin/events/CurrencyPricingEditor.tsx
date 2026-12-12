import { useState } from 'react'
import { AlertTriangle, Plus, Trash2 } from 'lucide-react'
import {
  CURRENCY_CODES, computePrice, currencyPricingGaps, formatMoney, pricingAt, pricingFor, roomLabel, sortedTiers,
  type CurrencyCode, type CurrencyPricing, type CurrencyPricingMap, type PricingConfig, type TransferDetails,
} from '@icpe/shared'

/**
 * „Cenniki w euro i dolarach” — STAŁE kwoty w walucie obcej obok cennika bazowego eventu.
 * Formularz trzyma tekst pól; do cennika trafiają tylko kwoty pokoi / poziomów / dodatków,
 * które istnieją w cenniku bazowym (po `id`). Limity, pojemności, progi %, daty i nazwy poziomów,
 * harmonogram i diety są wspólne — edytuje się je w cenniku bazowym.
 */

export interface CurrencyTierForm { mealsFee: string; formationFee: string; overnightMealsFee: string; rooms: Record<string, string> }
export interface CurrencyForm {
  perStay: boolean
  formationFee: string
  mealsFee: string
  overnightMealsFee: string
  transport: string
  bedding: string
  rooms: Record<string, string>
  brackets: Record<string, string>
  addons: Record<string, string>
  tiers: Record<string, CurrencyTierForm>
  transfer: Record<keyof TransferDetails, string>
}
export type CurrencyForms = Partial<Record<CurrencyCode, CurrencyForm>>

const EMPTY_TRANSFER: Record<keyof TransferDetails, string> = { recipient: '', account: '', swift: '', bankName: '', bankAddress: '' }
const s = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? String(v) : '')
const num = (v: string | undefined) => {
  const t = (v ?? '').trim().replace(',', '.')
  if (t === '') return undefined
  const n = parseFloat(t)
  return Number.isFinite(n) && n >= 0 ? n : undefined
}
const strMap = (m: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(m ?? {}).map(([k, v]) => [k, s(v)]))
const SYMBOL: Record<string, string> = { PLN: 'zł', EUR: '€', USD: '$' }

export function emptyCurrencyForm(): CurrencyForm {
  return { perStay: true, formationFee: '', mealsFee: '', overnightMealsFee: '', transport: '', bedding: '', rooms: {}, brackets: {}, addons: {}, tiers: {}, transfer: { ...EMPTY_TRANSFER } }
}

/** Cennik (`pricingConfig.currencies`) + dane przelewu (`paymentInfo.byCurrency`) → formularz. */
export function currencyFormsFrom(pc: PricingConfig | null | undefined, paymentInfo: unknown): CurrencyForms {
  const out: CurrencyForms = {}
  const by = ((paymentInfo ?? {}) as { byCurrency?: Record<string, Partial<TransferDetails>> }).byCurrency ?? {}
  for (const code of CURRENCY_CODES) {
    const cp = pc?.currencies?.[code]
    const tr = by[code]
    if (!cp && !tr) continue
    out[code] = {
      perStay: cp ? cp.perStay === true : true,
      formationFee: s(cp?.formationFee),
      mealsFee: s(cp?.mealsFee),
      overnightMealsFee: s(cp?.overnightMealsFee),
      transport: s(cp?.options?.transport),
      bedding: s(cp?.options?.bedding),
      rooms: strMap(cp?.rooms),
      brackets: strMap(cp?.bracketMealsDiscounts),
      addons: strMap(cp?.addons),
      tiers: Object.fromEntries(Object.entries(cp?.tiers ?? {}).map(([id, t]) => [id, {
        mealsFee: s(t?.mealsFee), formationFee: s(t?.formationFee), overnightMealsFee: s(t?.overnightMealsFee), rooms: strMap(t?.rooms),
      }])),
      transfer: { ...EMPTY_TRANSFER, ...Object.fromEntries(Object.entries(tr ?? {}).filter(([, v]) => typeof v === 'string')) } as Record<keyof TransferDetails, string>,
    }
  }
  return out
}

/** Formularz → `pricingConfig.currencies` (tylko waluty obce względem waluty bazowej; tylko istniejące pokoje / poziomy / dodatki). */
export function currencyFormsToConfig(forms: CurrencyForms, base: PricingConfig): CurrencyPricingMap {
  const out: CurrencyPricingMap = {}
  const baseCur = base.currency ?? 'PLN'
  for (const code of CURRENCY_CODES) {
    const f = forms[code]
    if (!f || code === baseCur) continue
    const pick = (ids: string[], src: Record<string, string>) => {
      const m: Record<string, number> = {}
      for (const id of ids) { const n = num(src[id]); if (n !== undefined) m[id] = n }
      return m
    }
    const roomIds = (base.rooms ?? []).map((r) => String(r.id))
    const cp: CurrencyPricing = { perStay: f.perStay }
    // Opłata formacyjna, transport i pościel: gdy w cenniku bazowym są zerowe, puste pole = 0.
    const orZero = (v: string, baseValue: number | undefined) => num(v) ?? ((baseValue ?? 0) > 0 ? undefined : 0)
    const formation = orZero(f.formationFee, base.formationFee)
    if (formation !== undefined) cp.formationFee = formation
    const meals = orZero(f.mealsFee, base.mealsFee)
    if (meals !== undefined) cp.mealsFee = meals
    const overnight = num(f.overnightMealsFee)
    if (overnight !== undefined && (base.overnightMealsFee ?? 0) > 0) cp.overnightMealsFee = overnight
    const options: { transport?: number; bedding?: number } = {}
    const tr = orZero(f.transport, base.options?.transport)
    if (tr !== undefined) options.transport = tr
    const bd = orZero(f.bedding, base.options?.bedding)
    if (bd !== undefined) options.bedding = bd
    cp.options = options
    cp.rooms = pick(roomIds, f.rooms)
    const br = pick((base.childBrackets ?? []).filter((b) => (b.mealsDiscountAmount ?? 0) > 0).map((b) => String(b.ltAge)), f.brackets)
    if (Object.keys(br).length) cp.bracketMealsDiscounts = br
    const ad = pick((base.addons ?? []).filter((a) => (Number(a?.price) || 0) > 0).map((a) => String(a.id)), f.addons)
    if (Object.keys(ad).length) cp.addons = ad
    const tiers: NonNullable<CurrencyPricing['tiers']> = {}
    for (const t of base.priceTiers ?? []) {
      const tf = f.tiers[String(t.id)]
      if (!tf) continue
      const rooms = pick(roomIds, tf.rooms)
      const m = num(tf.mealsFee)
      const fo = num(tf.formationFee)
      const ov = num(tf.overnightMealsFee)
      const entry = {
        ...(m !== undefined ? { mealsFee: m } : {}),
        ...(fo !== undefined ? { formationFee: fo } : {}),
        ...(ov !== undefined ? { overnightMealsFee: ov } : {}),
        ...(Object.keys(rooms).length ? { rooms } : {}),
      }
      if (Object.keys(entry).length) tiers[String(t.id)] = entry
    }
    if (Object.keys(tiers).length) cp.tiers = tiers
    out[code] = cp
  }
  return out
}

/** Formularz → `paymentInfo.byCurrency` (tylko waluty obce z cennikiem i choć jednym wypełnionym polem). */
export function currencyFormsToTransfers(forms: CurrencyForms, baseCur: string): Record<string, TransferDetails> {
  const out: Record<string, TransferDetails> = {}
  for (const code of CURRENCY_CODES) {
    const f = forms[code]
    if (!f || code === baseCur) continue
    const t: TransferDetails = {}
    for (const k of Object.keys(EMPTY_TRANSFER) as Array<keyof TransferDetails>) if (f.transfer[k]?.trim()) t[k] = f.transfer[k].trim()
    if (Object.keys(t).length) out[code] = t
  }
  return out
}

/** Braki cenników walut (pusta lista = można zapisać). `pricing` = cały cennik do zapisu, z `currencies`. */
export function currencyFormsGaps(pricing: PricingConfig): Array<{ currency: CurrencyCode; gaps: string[] }> {
  const out: Array<{ currency: CurrencyCode; gaps: string[] }> = []
  for (const code of CURRENCY_CODES) {
    if (!pricing.currencies?.[code] || code === (pricing.currency ?? 'PLN')) continue
    const gaps = currencyPricingGaps(pricing, code)
    if (gaps.length) out.push({ currency: code, gaps })
  }
  return out
}
export function currencyFormsError(pricing: PricingConfig): string | null {
  const g = currencyFormsGaps(pricing)
  if (!g.length) return null
  return g.map((x) => `Cennik ${x.currency} jest niekompletny — uzupełnij: ${x.gaps.join('; ')}.`).join(' ') + ' NIC nie zostało zapisane (brak kwoty oznaczałby cenę 0 w tej walucie).'
}

interface Props {
  /** cennik bazowy z formularza (już z ostatecznymi `id` pokoi, poziomów i dodatków), BEZ `currencies` */
  base: PricingConfig
  forms: CurrencyForms
  onChange: (forms: CurrencyForms) => void
  /** event przyjmuje przelewy — wtedy brak rachunku w walucie jest ostrzeżeniem */
  transferEnabled: boolean
  inputCls: string
  inputStyle: React.CSSProperties
}

export default function CurrencyPricingEditor({ base, forms, onChange, transferEnabled, inputCls, inputStyle }: Props) {
  const baseCur = (base.currency ?? 'PLN') as CurrencyCode
  const foreign = CURRENCY_CODES.filter((c) => c !== baseCur)
  const [view, setView] = useState<CurrencyCode>(baseCur)
  const active = view !== baseCur && forms[view] ? view : baseCur
  const f = active !== baseCur ? forms[active]! : null
  const set = (patch: Partial<CurrencyForm>) => { if (f) onChange({ ...forms, [active]: { ...f, ...patch } }) }
  const setTier = (id: string, patch: Partial<CurrencyTierForm>) => {
    if (!f) return
    const cur = f.tiers[id] ?? { mealsFee: '', formationFee: '', overnightMealsFee: '', rooms: {} }
    set({ tiers: { ...f.tiers, [id]: { ...cur, ...patch } } })
  }
  const clean = (v: string) => v.replace(/[^\d.,]/g, '')
  const sym = SYMBOL[active] ?? active
  const tiers = sortedTiers(base)
  const tierName = (n: unknown, fallback: string) => (typeof n === 'string' ? n : n && typeof n === 'object' ? String((n as Record<string, string>).pl ?? Object.values(n as Record<string, string>)[0] ?? '') : '') || fallback

  // Cennik do podglądu i listy braków: bazowy + aktualny stan formularza walut.
  const withCur: PricingConfig = { ...base, currencies: currencyFormsToConfig(forms, base) }
  const gaps = f ? currencyPricingGaps(withCur, active) : []
  const amountBox = (value: string, onValue: (v: string) => void, label: string, required: boolean, placeholder = '') => (
    <input
      value={value}
      onChange={(e) => onValue(clean(e.target.value))}
      inputMode="decimal"
      placeholder={placeholder}
      aria-label={label}
      className={inputCls}
      style={{ ...inputStyle, width: 100, ...(required && num(value) === undefined ? { borderColor: 'var(--warn)' } : {}) }}
    />
  )
  const unitLabel = (unit: 'person' | 'room' | undefined) =>
    f?.perStay ? (unit === 'room' ? `${sym} za pokój / pobyt` : `${sym} za osobę / pobyt`) : unit === 'room' ? `${sym} za pokój / noc` : `${sym} za osobę / noc`

  // ── Podgląd cen końcowych dla gościa (kolumny = poziomy cen) ──
  const levels: Array<{ name: string; date: string }> = [
    { name: tierName(base.baseTierName, 'Ceny podstawowe'), date: '1970-01-01' },
    ...tiers.map((t) => ({ name: tierName(t.name, t.from), date: t.from })),
  ]
  const preview = (() => {
    if (!f) return []
    const cfgAt = (date: string) => pricingAt(pricingFor(withCur, active), date)
    const adult = { type: 'adult' as const, age: 40 }
    const money = (n: number) => formatMoney(n, active, 'pl')
    const rows: Array<{ label: string; cells: string[] }> = []
    const price = (date: string, roomId: string, people: Array<{ type: 'adult' | 'child'; age: number }>) =>
      computePrice({ rooms: [{ roomId, participants: people }] }, cfgAt(date))
    for (const r of base.rooms ?? []) {
      const name = roomLabel(r.name, 'pl') || String(r.id)
      if (r.priceUnit === 'room') {
        if ((r.cap ?? 1) <= 2) {
          const people = Array.from({ length: Math.max(1, r.cap ?? 1) }, () => adult)
          rows.push({ label: `${name} — ${people.length} os. łącznie`, cells: levels.map((l) => money(price(l.date, r.id, people).total)) })
        } else {
          rows.push({ label: `${name} — sam pokój / domek`, cells: levels.map((l) => money(price(l.date, r.id, [adult]).accommodation)) })
          rows.push({ label: `${name} — wyżywienie i opłaty od osoby`, cells: levels.map((l) => { const p = price(l.date, r.id, [adult]); return money(p.meals + p.formation) }) })
        }
      } else {
        rows.push({ label: `${name} — osoba dorosła`, cells: levels.map((l) => money(price(l.date, r.id, [adult]).total)) })
        let from = 0
        for (const b of base.childBrackets ?? []) {
          const kid = { type: 'child' as const, age: Math.max(0, b.ltAge - 1) }
          const differs = levels.some((l) => price(l.date, r.id, [kid]).total !== price(l.date, r.id, [adult]).total)
          if (differs) rows.push({ label: `${name} — dziecko ${from}–${b.ltAge - 1} lat`, cells: levels.map((l) => money(price(l.date, r.id, [kid]).total)) })
          from = b.ltAge
        }
      }
    }
    if (!(base.rooms ?? []).length) {
      rows.push({ label: 'Osoba dorosła (bez noclegu)', cells: levels.map((l) => money(computePrice({ rooms: [], withoutRoom: [adult] }, cfgAt(l.date)).total)) })
    }
    return rows
  })()

  const pill = (on: boolean): React.CSSProperties => ({
    background: on ? 'var(--brand)' : 'transparent', color: on ? '#fff' : 'var(--ink)', border: `1px solid ${on ? 'var(--brand)' : 'var(--border)'}`, cursor: 'pointer',
  })
  const rowCls = 'flex items-center gap-2 flex-wrap text-sm'
  const labelStyle: React.CSSProperties = { minWidth: 210, maxWidth: 280 }

  return (
    <section className="flex flex-col gap-3 rounded-[14px] border p-4" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
      <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>Cenniki w walutach (PLN / EUR / USD)</p>
      <p className="text-xs -mt-2" style={{ color: 'var(--muted)' }}>
        Gość widzi i płaci kwoty z cennika swojej waluty: kraj zamieszkania Polska → PLN, pozostała Europa → EUR, reszta świata → USD
        (gdy kraju brak — język strony). Kwoty w walutach obcych są stałe: wpisujesz je ręcznie, nic nie jest przeliczane po kursie.
        Event bez cennika w danej walucie pokazuje tym gościom walutę bazową ({baseCur}).
      </p>
      <div className="flex items-center gap-2 flex-wrap" role="tablist" aria-label="Widok cennika w walucie">
        <button type="button" role="tab" aria-selected={active === baseCur} onClick={() => setView(baseCur)} className="rounded-full px-3 py-1.5 text-xs font-semibold" style={pill(active === baseCur)}>
          {baseCur} (bazowy)
        </button>
        {foreign.filter((c) => forms[c]).map((c) => (
          <button key={c} type="button" role="tab" aria-selected={active === c} onClick={() => setView(c)} className="rounded-full px-3 py-1.5 text-xs font-semibold" style={pill(active === c)}>
            {c}
            {currencyPricingGaps(withCur, c).length > 0 ? ' ⚠' : ''}
          </button>
        ))}
        {foreign.filter((c) => !forms[c]).map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => { onChange({ ...forms, [c]: emptyCurrencyForm() }); setView(c) }}
            className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-semibold"
            style={{ background: 'transparent', color: 'var(--brand)', border: '1px dashed var(--brand)', cursor: 'pointer' }}
          >
            <Plus size={12} /> Dodaj cennik {c}
          </button>
        ))}
      </div>

      {!f && (
        <p className="text-xs" style={{ color: 'var(--muted)' }}>
          Cennik bazowy ({baseCur}) edytujesz w polach tej sekcji: opłaty u góry, pokoje, poziomy cen, dodatki, zniżki dla dzieci.
          {foreign.some((c) => forms[c]) ? ' Wybierz walutę powyżej, żeby wpisać jej kwoty.' : ' Dodaj cennik EUR lub USD, żeby goście spoza Polski widzieli ceny w swojej walucie.'}
        </p>
      )}

      {f && (
        <>
          <label className="flex items-start gap-2 text-sm cursor-pointer" style={{ color: 'var(--ink)' }}>
            <input type="checkbox" checked={f.perStay} onChange={(e) => set({ perStay: e.target.checked })} style={{ marginTop: 3 }} />
            <span>
              Ceny zakwaterowania podaję <strong>za cały pobyt</strong> ({base.nights} {base.nights === 1 ? 'noc' : 'nocy'}), nie za noc
              <span className="block text-xs" style={{ color: 'var(--muted)' }}>
                Zalecane: pozwala wpisać okrągłe kwoty z ulotki, które nie dzielą się równo przez liczbę nocy. Cena gościa = zakwaterowanie + wyżywienie + opłata formacyjna.
              </span>
            </span>
          </label>

          <div className={rowCls} style={{ color: 'var(--ink)' }}>
            <span style={labelStyle}>Wyżywienie (cały pobyt, od osoby)</span>
            {amountBox(f.mealsFee, (v) => set({ mealsFee: v }), `Wyżywienie ${active}`, (base.mealsFee ?? 0) > 0)}
            <span style={{ color: 'var(--muted)' }}>{sym}</span>
            <span className="text-xs" style={{ color: 'var(--faint)' }}>bazowo: {base.mealsFee ?? 0} {SYMBOL[baseCur]}</span>
          </div>
          <div className={rowCls} style={{ color: 'var(--ink)' }}>
            <span style={labelStyle}>Opłata formacyjna (od osoby)</span>
            {amountBox(f.formationFee, (v) => set({ formationFee: v }), `Opłata formacyjna ${active}`, (base.formationFee ?? 0) > 0, (base.formationFee ?? 0) > 0 ? '' : '0')}
            <span style={{ color: 'var(--muted)' }}>{sym}</span>
            <span className="text-xs" style={{ color: 'var(--faint)' }}>bazowo: {base.formationFee ?? 0} {SYMBOL[baseCur]}</span>
          </div>
          {(base.overnightMealsFee ?? 0) > 0 && (
            <div className={rowCls} style={{ color: 'var(--ink)' }}>
              <span style={labelStyle}>Wyżywienie nocujących (od osoby)</span>
              {amountBox(f.overnightMealsFee, (v) => set({ overnightMealsFee: v }), `Wyżywienie nocujących ${active}`, true)}
              <span style={{ color: 'var(--muted)' }}>{f.perStay ? `${sym} za pobyt` : `${sym} za noc`}</span>
            </div>
          )}
          {(base.options?.transport ?? 0) > 0 && (
            <div className={rowCls} style={{ color: 'var(--ink)' }}>
              <span style={labelStyle}>Transport (na zgłoszenie)</span>
              {amountBox(f.transport, (v) => set({ transport: v }), `Transport ${active}`, true)}
              <span style={{ color: 'var(--muted)' }}>{sym}</span>
            </div>
          )}
          {(base.options?.bedding ?? 0) > 0 && (
            <div className={rowCls} style={{ color: 'var(--ink)' }}>
              <span style={labelStyle}>Pościel (od osoby)</span>
              {amountBox(f.bedding, (v) => set({ bedding: v }), `Pościel ${active}`, true)}
              <span style={{ color: 'var(--muted)' }}>{sym}</span>
            </div>
          )}

          <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>
            Zakwaterowanie — {tierName(base.baseTierName, 'ceny podstawowe')}
          </span>
          {(base.rooms ?? []).map((r) => (
            <div key={r.id} className={rowCls} style={{ color: 'var(--ink)' }}>
              <span className="truncate" style={labelStyle}>{roomLabel(r.name, 'pl') || '(bez nazwy)'}</span>
              {amountBox(f.rooms[r.id] ?? '', (v) => set({ rooms: { ...f.rooms, [r.id]: v } }), `Cena ${active}: ${roomLabel(r.name, 'pl')}`, true)}
              <span style={{ color: 'var(--muted)' }}>{unitLabel(r.priceUnit)}</span>
              <span className="text-xs" style={{ color: 'var(--faint)' }}>bazowo: {r.perPerson} {SYMBOL[baseCur]} / noc</span>
            </div>
          ))}
          {(base.rooms ?? []).length === 0 && <p className="text-xs" style={{ color: 'var(--faint)' }}>Event bez typów zakwaterowania.</p>}

          {(base.childBrackets ?? []).filter((b) => (b.mealsDiscountAmount ?? 0) > 0).map((b) => (
            <div key={b.ltAge} className={rowCls} style={{ color: 'var(--ink)' }}>
              <span style={labelStyle}>Zniżka kwotowa wyżywienia — dzieci do {b.ltAge} lat</span>
              {amountBox(f.brackets[String(b.ltAge)] ?? '', (v) => set({ brackets: { ...f.brackets, [String(b.ltAge)]: v } }), `Zniżka dziecka ${active}`, true)}
              <span style={{ color: 'var(--muted)' }}>{sym} mniej</span>
              <span className="text-xs" style={{ color: 'var(--faint)' }}>bazowo: {b.mealsDiscountAmount} {SYMBOL[baseCur]}</span>
            </div>
          ))}
          {(base.addons ?? []).filter((a) => (Number(a?.price) || 0) > 0).map((a) => (
            <div key={a.id} className={rowCls} style={{ color: 'var(--ink)' }}>
              <span className="truncate" style={labelStyle}>Dodatek: {roomLabel(a.name as string | Record<string, string>, 'pl') || a.id}</span>
              {amountBox(f.addons[a.id] ?? '', (v) => set({ addons: { ...f.addons, [a.id]: v } }), `Cena dodatku ${active}`, true)}
              <span style={{ color: 'var(--muted)' }}>{sym} za sztukę</span>
              <span className="text-xs" style={{ color: 'var(--faint)' }}>bazowo: {a.price} {SYMBOL[baseCur]}</span>
            </div>
          ))}

          {tiers.map((t) => {
            const tf = f.tiers[t.id] ?? { mealsFee: '', formationFee: '', overnightMealsFee: '', rooms: {} }
            return (
              <div key={t.id} className="flex flex-col gap-2 rounded-[12px] border p-3" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
                <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
                  Poziom „{tierName(t.name, t.id)}” — od {t.from}
                  <span className="font-normal text-xs" style={{ color: 'var(--faint)' }}> (data i nazwa wspólne dla wszystkich walut)</span>
                </p>
                <div className={rowCls} style={{ color: 'var(--ink)' }}>
                  <span style={labelStyle}>Wyżywienie (cały pobyt)</span>
                  {amountBox(tf.mealsFee, (v) => setTier(t.id, { mealsFee: v }), `Wyżywienie ${active}, poziom ${tierName(t.name, t.id)}`, typeof t.mealsFee === 'number', f.mealsFee)}
                  <span style={{ color: 'var(--muted)' }}>{sym}</span>
                </div>
                {(typeof t.formationFee === 'number' || (base.formationFee ?? 0) > 0) && (
                  <div className={rowCls} style={{ color: 'var(--ink)' }}>
                    <span style={labelStyle}>Opłata formacyjna</span>
                    {amountBox(tf.formationFee, (v) => setTier(t.id, { formationFee: v }), `Opłata formacyjna ${active}, poziom ${tierName(t.name, t.id)}`, typeof t.formationFee === 'number', f.formationFee)}
                    <span style={{ color: 'var(--muted)' }}>{sym}</span>
                  </div>
                )}
                {typeof t.overnightMealsFee === 'number' && (
                  <div className={rowCls} style={{ color: 'var(--ink)' }}>
                    <span style={labelStyle}>Wyżywienie nocujących</span>
                    {amountBox(tf.overnightMealsFee, (v) => setTier(t.id, { overnightMealsFee: v }), `Wyżywienie nocujących ${active}, poziom ${tierName(t.name, t.id)}`, true, f.overnightMealsFee)}
                    <span style={{ color: 'var(--muted)' }}>{f.perStay ? `${sym} za pobyt` : `${sym} za noc`}</span>
                  </div>
                )}
                {(base.rooms ?? []).map((r) => (
                  <div key={r.id} className={rowCls} style={{ color: 'var(--ink)' }}>
                    <span className="truncate" style={labelStyle}>{roomLabel(r.name, 'pl') || '(bez nazwy)'}</span>
                    {amountBox(tf.rooms[r.id] ?? '', (v) => setTier(t.id, { rooms: { ...tf.rooms, [r.id]: v } }), `Cena ${active}: ${roomLabel(r.name, 'pl')}, poziom ${tierName(t.name, t.id)}`, typeof t.rooms?.[r.id] === 'number', f.rooms[r.id] ?? '')}
                    <span style={{ color: 'var(--muted)' }}>{unitLabel(r.priceUnit)}</span>
                  </div>
                ))}
                <p className="text-xs" style={{ color: 'var(--faint)' }}>Puste pole bez żółtej ramki = kwota jak w poziomie pierwszym tej waluty.</p>
              </div>
            )
          })}

          {/* Podgląd cen końcowych — do porównania z ulotką */}
          <div className="rounded-[12px] border p-3 overflow-x-auto" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
            <p className="text-sm font-semibold mb-2" style={{ color: 'var(--ink)' }}>Ceny końcowe dla gościa w {active} (cały pobyt)</p>
            <table className="text-xs w-full" style={{ color: 'var(--ink)', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th className="text-left py-1 pr-3" style={{ color: 'var(--faint)' }}>Wariant</th>
                  {levels.map((l) => <th key={l.date} className="text-right py-1 pl-3" style={{ color: 'var(--faint)' }}>{l.name}</th>)}
                </tr>
              </thead>
              <tbody>
                {preview.map((row) => (
                  <tr key={row.label} style={{ borderTop: '1px solid var(--border)' }}>
                    <td className="py-1 pr-3">{row.label}</td>
                    {row.cells.map((c, i) => <td key={i} className="text-right py-1 pl-3 font-semibold">{c}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="text-xs mt-2" style={{ color: 'var(--faint)' }}>Liczone tym samym silnikiem co zgłoszenia. Brakująca kwota liczy się tu jako 0 — uzupełnij pola z żółtą ramką.</p>
          </div>

          {gaps.length > 0 && (
            <div className="flex items-start gap-2 text-xs px-3 py-2 rounded-[10px]" role="alert" style={{ background: 'var(--warn-soft)', color: 'var(--ink)', border: '1px solid var(--warn)' }}>
              <AlertTriangle size={14} style={{ color: 'var(--warn)', flexShrink: 0, marginTop: 1 }} />
              <div>
                <strong>Cennik {active} jest niekompletny — zapis eventu jest zablokowany.</strong> Brakuje: {gaps.join('; ')}.
              </div>
            </div>
          )}

          {/* Dane do przelewu w tej walucie */}
          <div className="flex flex-col gap-2 rounded-[12px] border p-3" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
            <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>Dane do przelewu w {active}</p>
            <p className="text-xs -mt-1" style={{ color: 'var(--muted)' }}>
              Osobny rachunek dla wpłat w {active}. Goście z cennikiem {active} widzą wyłącznie te dane (nigdy rachunku {baseCur}).
            </p>
            {([
              ['recipient', 'Odbiorca', 'np. ICPE Mission Polska'],
              ['account', `Numer rachunku / IBAN (${active})`, 'IBAN rachunku walutowego'],
              ['swift', 'SWIFT / BIC', 'kod SWIFT banku'],
              ['bankName', 'Bank', 'nazwa banku'],
              ['bankAddress', 'Adres banku', 'ulica, kod, miasto, kraj'],
            ] as Array<[keyof TransferDetails, string, string]>).map(([k, label, ph]) => (
              <label key={k} className="flex flex-col gap-1">
                <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>{label}</span>
                <input value={f.transfer[k]} onChange={(e) => set({ transfer: { ...f.transfer, [k]: e.target.value } })} placeholder={ph} className={inputCls} style={inputStyle} />
              </label>
            ))}
            {transferEnabled && !f.transfer.account.trim() && (
              <div className="flex items-start gap-2 text-xs px-3 py-2 rounded-[10px]" role="alert" style={{ background: 'var(--warn-soft)', color: 'var(--ink)', border: '1px solid var(--warn)' }}>
                <AlertTriangle size={14} style={{ color: 'var(--warn)', flexShrink: 0, marginTop: 1 }} />
                <span>
                  Brak numeru rachunku w {active}: goście z cennikiem {active} <strong>nie zobaczą płatności przelewem</strong>
                  {' '}(a jeśli to ich jedyna metoda — zobaczą informację, że dane do przelewu prześle organizator). Wpisz rachunek {active}, żeby mogli zapłacić przelewem.
                </span>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              if (!window.confirm(`Usunąć cennik ${active} i dane do przelewu w ${active}? Goście z tej strefy zobaczą ceny w ${baseCur}. Zapis nie powiedzie się, jeśli są już zgłoszenia w ${active}.`)) return
              const next = { ...forms }
              delete next[active]
              onChange(next)
              setView(baseCur)
            }}
            className="inline-flex items-center gap-1 text-xs font-semibold self-start"
            style={{ background: 'none', border: 'none', color: 'var(--err)', cursor: 'pointer' }}
          >
            <Trash2 size={13} /> Usuń cennik {active}
          </button>
        </>
      )}
    </section>
  )
}
