import { useMemo, useState } from 'react'
import { Copy, Download, Check } from 'lucide-react'
import Button from '@/components/ui/Button'
import { eventAddons, addonReport, addonLabel, type PricingConfig, type RegistrationDto } from '@icpe/shared'
import { buildCsv, copyText, downloadCsv, registrationsCsvFilename } from '@/lib/registrationsExport'
import { summarizeLodging, lodgingSummaryText, personsText, plural } from '@/lib/lodgingSummary'

/**
 * Panel ▸ Zgłoszenia ▸ „Noclegi i posiłki”: zestawienie dla ośrodka.
 *  - noclegi per typ zakwaterowania: pokoje / domki, limit i wolne, osoby w grupach wiekowych, osobonoce,
 *    wiersz „Bez noclegu” i suma kontrolna = osoby w aktywnych zgłoszeniach,
 *  - wyżywienie: wszyscy uczestnicy (+ podział nocujący / bez noclegu, posiłki dla nocujących),
 *  - lista imienna: pokoje z osobami, nr pokoju z „Zakwaterowania”, uwagi.
 * Liczy w przeglądarce z listy zgłoszeń, którą ekran już ma (`app/src/lib/lodgingSummary.ts`).
 */
export default function LodgingSummaryPanel({
  regs,
  pricingConfig,
  eventTitle,
  startsAt,
  endsAt,
  location,
  onOpen,
}: {
  regs: RegistrationDto[]
  pricingConfig: PricingConfig
  eventTitle: string
  startsAt?: string
  endsAt?: string
  location?: string | null
  onOpen: (r: RegistrationDto) => void
}) {
  const [copied, setCopied] = useState<boolean | null>(null)
  const [onlyMissing, setOnlyMissing] = useState(false)
  const nameOf = (r: RegistrationDto) => `${r.contact.firstName ?? ''} ${r.contact.lastName ?? ''}`.trim()

  const s = useMemo(() => summarizeLodging(regs, pricingConfig), [regs, pricingConfig])
  const addonDefs = useMemo(() => eventAddons(pricingConfig), [pricingConfig])
  const addons = useMemo(
    () => addonReport(addonDefs, regs.map((r) => ({ id: r.id, status: r.status, registrant: nameOf(r), createdAt: r.createdAt, options: r.options })))
      .map((a) => ({ ...a, name: addonLabel(addonDefs.find((d) => d.id === a.id)?.name ?? a.name, 'pl') })),
    [addonDefs, regs],
  )

  const day = (iso?: string) => {
    if (!iso) return ''
    const d = new Date(iso)
    return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric' })
  }
  const dates = startsAt ? (endsAt && day(endsAt) !== day(startsAt) ? `${day(startsAt)} – ${day(endsAt)}` : day(startsAt)) : ''
  const asOf = new Date().toLocaleString('pl-PL', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })

  async function handleCopy() {
    setCopied(await copyText(lodgingSummaryText(s, { eventTitle, dates, place: location ?? undefined, asOf, addons })))
    window.setTimeout(() => setCopied(null), 4000)
  }

  function handleCsv() {
    const g = s.groups
    const rows: unknown[][] = [
      ['Zestawienie noclegów i posiłków', eventTitle],
      ['Termin', dates],
      ['Miejsce', location ?? ''],
      ['Liczba nocy', s.hasAccommodation ? s.nights : 'bez noclegów'],
      ['Stan na dzień', asOf],
      [],
    ]
    if (s.hasAccommodation) {
      rows.push(
        ['Noclegi'],
        ['Typ zakwaterowania', 'Pokoje / domki', 'w tym z rezerwy gości specjalnych', 'Limit', 'Zablokowane dla gości specjalnych', 'Wolne', ...g.map((x) => x.label), 'Razem osób', 'Osobonoce'],
        ...s.types.map((t) => [
          t.label,
          t.id === '__none' ? '' : t.rooms,
          t.id === '__none' ? '' : t.roomsReserved,
          t.id === '__none' ? '' : t.stock || 'bez limitu',
          t.id === '__none' ? '' : t.reserved,
          t.left ?? '',
          ...g.map((x) => t.counts[x.id] ?? 0),
          t.people,
          t.id === '__none' ? '' : t.personNights,
        ]),
        ['Suma (osoby w aktywnych zgłoszeniach)', s.roomsTotal, '', '', '', '', ...g.map((x) => s.totals[x.id] ?? 0), s.people, s.personNights],
        [],
      )
    }
    rows.push(
      ['Wyżywienie'],
      ['Pozycja', ...g.map((x) => x.label), 'Razem'],
      ...s.meals.map((m) => [m.label, ...g.map((x) => m.counts[x.id] ?? 0), m.total]),
      [],
    )
    const ordered = addons.filter((a) => a.ordered > 0)
    if (ordered.length) {
      rows.push(['Dodatki'], ['Dodatek', 'Zamówiono', 'Limit'], ...ordered.map((a) => [a.name, a.ordered, a.limit || 'bez limitu']), [])
    }
    rows.push(
      ['Lista imienna'],
      ['Typ zakwaterowania', 'Osoby', 'Liczba osób', 'Nr pokoju', 'Uwagi do pokoju', 'Zgłaszający', 'Nr zgłoszenia', 'Rezerwa gości specjalnych'],
      ...s.list.map((l) => [l.roomTypeLabel, personsText(l.persons), l.persons.length, l.roomLabel, l.roomNote, l.registrant, l.registrationId, l.reservedPool ? 'tak' : '']),
    )
    downloadCsv(registrationsCsvFilename(eventTitle, new Date(), 'noclegi'), buildCsv(rows))
  }

  const th = 'text-left text-xs font-semibold uppercase tracking-wider px-3 py-2'
  const td = 'px-3 py-2 text-sm'
  const num = `${td} text-right tabular-nums`
  const byId = new Map(regs.map((r) => [r.id, r]))
  const openLink = (id: string, label: string) => {
    const r = byId.get(id)
    return r ? (
      <button type="button" onClick={() => onOpen(r)} className="text-left underline" style={{ background: 'none', border: 'none', padding: 0, color: 'var(--brand)', cursor: 'pointer' }}>
        {label || id}
      </button>
    ) : <>{label || id}</>
  }
  const listRows = onlyMissing ? s.list.filter((l) => l.roomTypeId && !l.roomLabel) : s.list
  const missingLabels = s.withRoomRegistrations - s.withRoomLabel

  return (
    <div className="rounded-[16px] border p-4 flex flex-col gap-5" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
      <div className="flex items-start gap-3 flex-wrap">
        <div className="flex-1" style={{ minWidth: 260 }}>
          <p className="text-base font-semibold" style={{ color: 'var(--ink)' }}>Noclegi i posiłki — zestawienie dla ośrodka</p>
          <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>
            Liczone są osoby z aktywnych zgłoszeń (bez anulowanych i listy rezerwowej): {s.people} os. w {s.registrations} zgłoszeniach.
            {s.hasAccommodation
              ? ` Nocujący: ${s.overnight} os. w ${s.roomsTotal} ${plural(s.roomsTotal, 'pokoju/domku', 'pokojach/domkach', 'pokojach/domkach')}, ${s.nights} ${plural(s.nights, 'noc', 'noce', 'nocy')}, ${s.personNights} osobonocy.${s.withoutRoom ? ` Bez noclegu: ${s.withoutRoom} os.` : ''}`
              : ' Ten event nie ma noclegów (brak typów pokoi albo 0 nocy w cenniku).'}
            {' '}Stan na: {asOf}.
          </p>
        </div>
        <Button size="sm" variant="outline" onClick={() => { void handleCopy() }}>
          {copied ? <Check size={14} /> : <Copy size={14} />} {copied ? 'Skopiowano' : copied === false ? 'Nie udało się skopiować' : 'Kopiuj podsumowanie'}
        </Button>
        <Button size="sm" variant="outline" onClick={handleCsv}>
          <Download size={14} /> Eksport CSV
        </Button>
      </div>

      {/* Noclegi */}
      {s.hasAccommodation && (
        <div className="flex flex-col gap-2">
          <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Noclegi wg typu zakwaterowania</p>
          <div className="overflow-x-auto rounded-[12px] border" style={{ borderColor: 'var(--border)' }}>
            <table className="w-full" style={{ borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: 'var(--surface-2)', color: 'var(--faint)' }}>
                  <th className={th}>Typ</th>
                  <th className={`${th} text-right`}>Pokoje / domki</th>
                  <th className={`${th} text-right`}>Wolne</th>
                  {s.groups.map((g) => <th key={g.id} className={`${th} text-right`}>{g.label}</th>)}
                  <th className={`${th} text-right`}>Razem os.</th>
                  <th className={`${th} text-right`}>Osobonoce</th>
                </tr>
              </thead>
              <tbody>
                {s.types.map((t) => {
                  const none = t.id === '__none'
                  const over = t.left !== null && t.left < 0
                  return (
                    <tr key={t.id} style={{ borderTop: '1px solid var(--border)', ...(none ? { background: 'var(--surface-2)' } : {}) }}>
                      <td className={td} style={{ color: t.unknown ? 'var(--warn)' : 'var(--ink)' }}>
                        {t.label}
                        {t.roomsReserved > 0 && <span className="text-xs" style={{ color: 'var(--faint)' }}> · z rezerwy: {t.roomsReserved}</span>}
                      </td>
                      <td className={num} style={{ color: 'var(--ink)' }}>
                        {none ? '—' : <>{t.rooms}{t.stock > 0 && <span style={{ color: 'var(--faint)' }}> / {t.stock}</span>}</>}
                      </td>
                      <td className={num} style={{ color: over ? 'var(--err)' : 'var(--muted)' }}>
                        {t.left === null ? (none ? '—' : 'bez limitu') : t.left}
                        {t.reserved > 0 && <span className="block text-xs" style={{ color: 'var(--faint)' }}>blokada: {t.reserved}</span>}
                      </td>
                      {s.groups.map((g) => <td key={g.id} className={num} style={{ color: 'var(--ink)' }}>{t.counts[g.id] ?? 0}</td>)}
                      <td className={`${num} font-semibold`} style={{ color: 'var(--ink)' }}>{t.people}</td>
                      <td className={num} style={{ color: 'var(--ink)' }}>{none ? '—' : t.personNights}</td>
                    </tr>
                  )
                })}
                <tr style={{ borderTop: '2px solid var(--border)', background: 'var(--surface-2)' }}>
                  <td className={`${td} font-semibold`} style={{ color: 'var(--ink)' }}>Suma kontrolna (osoby w aktywnych zgłoszeniach)</td>
                  <td className={`${num} font-semibold`} style={{ color: 'var(--ink)' }}>{s.roomsTotal}</td>
                  <td className={num} />
                  {s.groups.map((g) => <td key={g.id} className={`${num} font-semibold`} style={{ color: 'var(--ink)' }}>{s.totals[g.id] ?? 0}</td>)}
                  <td className={`${num} font-semibold`} style={{ color: 'var(--ink)' }}>{s.people}</td>
                  <td className={`${num} font-semibold`} style={{ color: 'var(--ink)' }}>{s.personNights}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="text-xs" style={{ color: 'var(--faint)' }}>
            „Pokoje / domki” = zarezerwowane w zgłoszeniach / limit z cennika. „Wolne” = limit − zarezerwowane; pokoje zablokowane dla gości specjalnych („blokada”), których jeszcze nikt nie dostał, są tu liczone jako wolne, choć w zapisie publicznym nie są dostępne.
            Osobonoce = osoby nocujące × liczba nocy ({s.nights}). Dzieci liczą się do osób w pokoju także wtedy, gdy nocują gratis.
          </p>
        </div>
      )}

      {/* Wyżywienie */}
      <div className="flex flex-col gap-2">
        <p className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Wyżywienie</p>
        <div className="overflow-x-auto rounded-[12px] border" style={{ borderColor: 'var(--border)' }}>
          <table className="w-full" style={{ borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: 'var(--surface-2)', color: 'var(--faint)' }}>
                <th className={th}>Pozycja</th>
                {s.groups.map((g) => <th key={g.id} className={`${th} text-right`}>{g.label}</th>)}
                <th className={`${th} text-right`}>Razem</th>
              </tr>
            </thead>
            <tbody>
              {s.meals.map((m) => {
                const sub = m.id === 'overnight' || m.id === 'dayOnly'
                return (
                  <tr key={m.id} style={{ borderTop: '1px solid var(--border)' }}>
                    <td className={td} style={{ color: sub ? 'var(--muted)' : 'var(--ink)', paddingLeft: sub ? 28 : undefined }}>{m.label}</td>
                    {s.groups.map((g) => <td key={g.id} className={num} style={{ color: sub ? 'var(--muted)' : 'var(--ink)' }}>{m.counts[g.id] ?? 0}</td>)}
                    <td className={`${num} ${sub ? '' : 'font-semibold'}`} style={{ color: sub ? 'var(--muted)' : 'var(--ink)' }}>{m.total}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs" style={{ color: 'var(--faint)' }}>
          Każda osoba z aktywnego zgłoszenia jest na wyżywieniu przez cały pobyt (system nie zapisuje częściowych pobytów). Dzieci są w swoich grupach wiekowych także wtedy, gdy nie płacą — porcje liczy ośrodek.
          Podział na diety: „Diety i dodatki”.
        </p>
      </div>

      {addons.some((a) => a.ordered > 0) && (
        <p className="text-sm" style={{ color: 'var(--ink)' }}>
          <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Dodatki: </span>
          {addons.filter((a) => a.ordered > 0).map((a) => `${a.name} ${a.ordered}${a.limit ? ` / ${a.limit}` : ''}`).join(' · ')}
        </p>
      )}

      {/* Lista imienna */}
      {s.list.length > 0 && (
        <div className="flex flex-col gap-2">
          <div className="flex items-center gap-3 flex-wrap">
            <p className="text-xs font-semibold uppercase tracking-wider flex-1" style={{ color: 'var(--faint)' }}>
              Lista imienna: pokoje i osoby ({s.list.length})
              {s.hasAccommodation && s.withRoomRegistrations > 0 && (
                <span style={{ color: missingLabels ? 'var(--warn)' : 'var(--ok)', textTransform: 'none', letterSpacing: 0 }}>
                  {' '}· nr pokoju wpisany w {s.withRoomLabel} z {s.withRoomRegistrations} zgłoszeń z noclegiem
                </span>
              )}
            </p>
            {s.hasAccommodation && missingLabels > 0 && (
              <label className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--muted)', cursor: 'pointer' }}>
                <input type="checkbox" checked={onlyMissing} onChange={(e) => setOnlyMissing(e.target.checked)} />
                tylko bez numeru pokoju
              </label>
            )}
          </div>
          <div className="overflow-x-auto rounded-[12px] border" style={{ borderColor: 'var(--border)' }}>
            <table className="w-full" style={{ borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: 'var(--surface-2)', color: 'var(--faint)' }}>
                  <th className={th}>Typ</th>
                  <th className={th}>Osoby</th>
                  {s.hasAccommodation && <th className={th}>Nr pokoju</th>}
                  {s.hasAccommodation && <th className={th}>Uwagi do pokoju</th>}
                  <th className={th}>Zgłaszający</th>
                </tr>
              </thead>
              <tbody>
                {listRows.map((l, i) => (
                  <tr key={`${l.registrationId}-${l.roomTypeId}-${i}`} style={{ borderTop: '1px solid var(--border)' }}>
                    <td className={td} style={{ color: l.roomTypeId ? 'var(--ink)' : 'var(--muted)' }}>
                      {l.roomTypeLabel}
                      {l.reservedPool && <span className="block text-xs" style={{ color: 'var(--faint)' }}>rezerwa gości specjalnych</span>}
                    </td>
                    <td className={td} style={{ color: 'var(--ink)' }}>{personsText(l.persons)}</td>
                    {s.hasAccommodation && (
                      <td className={td} style={{ color: l.roomLabel ? 'var(--ink)' : 'var(--faint)' }}>{l.roomTypeId ? (l.roomLabel || 'nie przydzielono') : '—'}</td>
                    )}
                    {s.hasAccommodation && (
                      <td className={td} style={{ color: l.roomNote ? 'var(--ink)' : 'var(--faint)', overflowWrap: 'anywhere' }}>{l.roomNote || '—'}</td>
                    )}
                    <td className={td}>{openLink(l.registrationId, l.registrant)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs" style={{ color: 'var(--faint)' }}>
            Numer pokoju i uwagi wpisujesz w zakładce „Zakwaterowanie” (jeden wpis na zgłoszenie — przy kilku pokojach w zgłoszeniu wpisz np. „H12, H13”).
            Skład pokoi zmienisz w „Edytuj zgłoszenie”.
          </p>
        </div>
      )}
    </div>
  )
}
