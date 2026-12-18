import type { ReactNode } from 'react'
import type { DeclarationText } from '@icpe/shared'
import { pickDeclarationText } from '@icpe/shared'

/**
 * „Deklaracje udziału” (np. ewangelizacja po rekolekcjach): pole wyboru przy każdej osobie.
 * Wspólne dla lejka (krok „Preferencje”) i strony zgłoszenia gościa (`/z/<token>`).
 * Niezobowiązujące — nie zmienia ceny ani miejsc. Stan NIE trafia do analityki ani do adresu strony.
 */
export interface DeclarationCheckItem {
  id: string
  label: DeclarationText
  description?: DeclarationText
  /** tylko odczyt (np. minął termin zmian) + komunikat pod spodem */
  readOnly?: boolean
  note?: ReactNode
}

export interface DeclarationCheckPerson {
  key: string
  name: string
  values: Record<string, boolean>
}

function Box({ checked, disabled }: { checked: boolean; disabled?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className="flex items-center justify-center shrink-0 rounded-[6px] transition-all duration-150"
      style={{
        width: 20,
        height: 20,
        marginTop: 1,
        border: checked ? '2px solid var(--brand)' : '2px solid var(--border)',
        background: checked ? 'var(--brand)' : 'transparent',
        opacity: disabled ? 0.55 : 1,
      }}
    >
      {checked && (
        <svg width="11" height="8" viewBox="0 0 11 8" fill="none">
          <path d="M1 4L4 7L10 1" stroke="white" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )}
    </span>
  )
}

export default function DeclarationChecks({
  items,
  people,
  lang,
  onToggle,
  busyKey,
}: {
  items: DeclarationCheckItem[]
  people: DeclarationCheckPerson[]
  lang: string
  onToggle: (personKey: string, id: string, on: boolean) => void
  /** `${personKey}:${id}` pozycji, która właśnie się zapisuje (strona gościa) */
  busyKey?: string | null
}) {
  if (!items.length || !people.length) return null
  const single = people.length === 1
  return (
    <div className="flex flex-col gap-3">
      {items.map((it) => {
        const label = pickDeclarationText(it.label, lang)
        const description = pickDeclarationText(it.description, lang)
        const row = (p: DeclarationCheckPerson, text: string, strong: boolean) => {
          const checked = p.values[it.id] === true
          const disabled = !!it.readOnly || busyKey === `${p.key}:${it.id}`
          return (
            <label
              key={p.key}
              className="flex items-start gap-3"
              style={{ cursor: disabled ? 'default' : 'pointer', minHeight: 28 }}
            >
              <input
                type="checkbox"
                className="sr-only"
                checked={checked}
                disabled={disabled}
                onChange={(e) => onToggle(p.key, it.id, e.target.checked)}
              />
              <Box checked={checked} disabled={disabled} />
              <span className={strong ? 'text-sm font-semibold' : 'text-sm font-medium'} style={{ color: 'var(--ink)' }}>
                {text}
              </span>
            </label>
          )
        }
        return (
          <div
            key={it.id}
            data-declaration={it.id}
            className="flex flex-col gap-2 rounded-[15px] px-4 py-3"
            style={{ border: '1px solid var(--border)', background: 'var(--surface)' }}
          >
            {single ? (
              row(people[0], label, true)
            ) : (
              <span className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>{label}</span>
            )}
            {description && (
              <p className="text-xs" style={{ color: 'var(--muted)', marginLeft: single ? 32 : 0 }}>{description}</p>
            )}
            {!single && <div className="flex flex-col gap-2 pt-1">{people.map((p) => row(p, p.name, false))}</div>}
            {it.note && <div className="text-xs" style={{ color: 'var(--muted)' }}>{it.note}</div>}
          </div>
        )
      })}
    </div>
  )
}
