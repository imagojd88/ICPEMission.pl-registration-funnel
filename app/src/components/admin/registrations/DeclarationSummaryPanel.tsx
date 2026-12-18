import { useMemo } from 'react'
import { Download } from 'lucide-react'
import Button from '@/components/ui/Button'
import { summarizeDeclarations, declarationCsvRows, type DeclarationsConfig, type RegistrationDto } from '@icpe/shared'
import { buildCsv, csvDateTime, downloadCsv, registrationsCsvFilename } from '@/lib/registrationsExport'
import { countryName } from '@/lib/countries'

/**
 * Panel ▸ Zgłoszenia ▸ „Deklaracje udziału”: lista chętnych na wydarzenie towarzyszące (np. ewangelizacja
 * po rekolekcjach). Liczy OSOBY w aktywnych zgłoszeniach (bez anulowanych i listy rezerwowej — jak licznik miejsc
 * i zestawienie diet), w przeglądarce, z listy zgłoszeń, którą ekran już ma (`shared/src/declarations.ts`).
 * Dane wrażliwe (przekonania religijne): tylko w panelu i w pliku pobieranym przez administratora.
 */
export default function DeclarationSummaryPanel({
  regs,
  config,
  eventTitle,
  onlyDeclared,
  onOnlyDeclared,
  onOpen,
}: {
  regs: RegistrationDto[]
  config: DeclarationsConfig
  eventTitle: string
  /** filtr listy zgłoszeń: tylko zgłoszenia, w których ktoś zadeklarował udział */
  onlyDeclared: boolean
  onOnlyDeclared: (v: boolean) => void
  onOpen: (r: RegistrationDto) => void
}) {
  const summary = useMemo(
    () => summarizeDeclarations(config, regs.map((r) => ({ id: r.id, status: r.status, locale: r.locale, contact: r.contact, participants: r.participants }))),
    [config, regs],
  )
  const byId = new Map(regs.map((r) => [r.id, r]))
  const th = 'text-left text-xs font-semibold uppercase tracking-wider px-3 py-2'
  const td = 'px-3 py-2 text-sm'

  function handleCsv(id: string) {
    const item = summary.find((s) => s.id === id)
    if (!item) return
    const rows = declarationCsvRows(item).map((row, i) => (i === 0 ? row : row.map((c, ci) => (ci === 8 ? csvDateTime(c) : c))))
    downloadCsv(registrationsCsvFilename(eventTitle, new Date(), `deklaracje-${item.id}`), buildCsv([[item.label], [`Osób: ${item.count}`], [], ...rows]))
  }

  return (
    <div className="rounded-[15px] border p-5 flex flex-col gap-5" data-panel="declarations" style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: '0 2px 12px rgba(0,0,0,0.06)' }}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <p className="font-bold text-sm" style={{ color: 'var(--ink)' }}>Deklaracje udziału w wydarzeniu towarzyszącym</p>
          <p className="text-xs" style={{ color: 'var(--muted)' }}>
            Osoby z aktywnych zgłoszeń (bez anulowanych i listy rezerwowej), które zaznaczyły deklarację. Deklaracja jest niezobowiązująca
            i może się zmieniać — przed wysłaniem listy dalej pobierz ją ponownie.
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>
          <input type="checkbox" className="accent-[var(--brand)] w-4 h-4" checked={onlyDeclared} onChange={(e) => onOnlyDeclared(e.target.checked)} />
          Pokaż na liście tylko zgłoszenia z deklaracją
        </label>
      </div>

      {summary.length === 0 && (
        <p className="text-sm" style={{ color: 'var(--muted)' }}>
          Ten event nie ma deklaracji. Dodasz ją w „Eventy” ▸ „Edytuj” ▸ „Wydarzenie towarzyszące (deklaracja udziału)”.
        </p>
      )}

      {summary.map((s) => (
        <div key={s.id} className="flex flex-col gap-2" data-declaration={s.id}>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
              {s.label}: <span className="tabular-nums" data-count>{s.count}</span> {s.count === 1 ? 'osoba' : 'osób'}
              <span className="font-normal" style={{ color: 'var(--muted)' }}> · zgłoszeń: {s.registrations}{!s.enabled ? ' · deklaracja WYŁĄCZONA' : ''}{s.changeUntil ? ` · goście zmieniają do ${s.changeUntil}` : ''}</span>
            </p>
            <Button variant="outline" size="sm" onClick={() => handleCsv(s.id)} disabled={s.count === 0}>
              <Download size={14} /> Eksport listy chętnych (CSV)
            </Button>
          </div>
          {s.count === 0 ? (
            <p className="text-sm" style={{ color: 'var(--muted)' }}>Nikt jeszcze nie zadeklarował udziału.</p>
          ) : (
            <div className="overflow-x-auto rounded-[12px] border" style={{ borderColor: 'var(--border)' }}>
              <table className="w-full" style={{ borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ background: 'var(--surface-2)', color: 'var(--faint)' }}>
                    <th className={th}>Imię i nazwisko</th>
                    <th className={th}>Kraj</th>
                    <th className={th}>Zgłaszający</th>
                    <th className={th}>E-mail</th>
                    <th className={th}>Telefon</th>
                    <th className={th}>Język</th>
                    <th className={th}>Zmieniono</th>
                  </tr>
                </thead>
                <tbody>
                  {s.people.map((p, i) => {
                    const r = byId.get(p.registrationId)
                    return (
                      <tr key={`${p.registrationId}-${i}`} style={{ borderTop: '1px solid var(--border)' }}>
                        <td className={td} style={{ color: 'var(--ink)' }}>
                          {p.firstName} {p.lastName}
                          {p.child && <span className="text-xs" style={{ color: 'var(--faint)' }}> · dziecko{p.age !== null ? `, ${p.age} l.` : ''}</span>}
                        </td>
                        <td className={td} style={{ color: 'var(--ink)' }}>{p.countryCode ? countryName(p.countryCode, 'pl') || p.countryCode : '—'}</td>
                        <td className={td}>
                          {r ? (
                            <button type="button" onClick={() => onOpen(r)} className="underline" style={{ background: 'none', border: 'none', padding: 0, color: 'var(--brand)', cursor: 'pointer' }}>
                              {p.registrant || p.registrationId}
                            </button>
                          ) : p.registrant}
                        </td>
                        <td className={td} style={{ color: 'var(--ink)', overflowWrap: 'anywhere' }}>{p.email || '—'}</td>
                        <td className={td} style={{ color: 'var(--ink)' }}>{p.phone || '—'}</td>
                        <td className={td} style={{ color: 'var(--ink)' }}>{p.locale.toUpperCase() || '—'}</td>
                        <td className={`${td} text-xs`} style={{ color: 'var(--muted)' }}>{csvDateTime(p.at)}{p.by === 'admin' ? ' · zmienił admin' : ''}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
