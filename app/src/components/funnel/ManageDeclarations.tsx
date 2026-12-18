import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { updateManagedDeclarations, type ManagedDeclarations } from '../../lib/api'
import { bcp47 } from '../../lib/utils'
import DeclarationChecks from './DeclarationChecks'

/**
 * Strona zgłoszenia gościa: „deklaracje udziału” (np. ewangelizacja po rekolekcjach) — przełącznik przy
 * każdej osobie, zapis OD RAZU, potwierdzenie na ekranie. Po terminie zmian / przy anulowanym zgłoszeniu
 * tylko odczyt z informacją. Celowo bez zdarzeń analityki (deklaracja może ujawniać przekonania religijne).
 */
export default function ManageDeclarations({
  token,
  data,
  onChange,
}: {
  token: string
  data: ManagedDeclarations
  onChange: (next: ManagedDeclarations) => void
}) {
  const { t, i18n } = useTranslation()
  const lng = i18n.language
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  if (!data.items.length || !data.people.length) return null

  const day = (iso: string) => {
    const d = new Date(`${iso}T12:00:00`)
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(bcp47(lng), { day: 'numeric', month: 'long', year: 'numeric' })
  }

  async function toggle(participantId: string, id: string, on: boolean) {
    if (busyKey) return
    setBusyKey(`${participantId}:${id}`)
    setMsg(null)
    try {
      const next = await updateManagedDeclarations(token, [{ participantId, id, on }])
      onChange(next)
      setMsg({ kind: 'ok', text: t('decl.saved') })
    } catch (e) {
      const status = (e as { status?: number } | null)?.status
      setMsg({ kind: 'err', text: status === 403 ? t('decl.save_forbidden') : t('decl.save_error') })
    } finally {
      setBusyKey(null)
    }
  }

  return (
    <div className="flex flex-col gap-3" data-section="declarations">
      <h2 className="text-base font-semibold" style={{ color: 'var(--ink)' }}>{t('decl.title')}</h2>
      <DeclarationChecks
        items={data.items.map((it) => ({
          id: it.id,
          label: it.label,
          description: it.description,
          readOnly: !!it.lock,
          note: it.lock === 'DEADLINE'
            ? t('decl.lock_DEADLINE', { date: it.changeUntil ? day(it.changeUntil) : '' })
            : it.lock === 'CANCELLED'
              ? t('decl.lock_CANCELLED')
              : it.lock
                ? t('decl.lock_DISABLED')
                : it.changeUntil
                  ? t('decl.change_until', { date: day(it.changeUntil) })
                  : t('decl.change_anytime'),
        }))}
        people={data.people.map((p) => ({ key: p.participantId, name: p.name, values: p.values }))}
        lang={lng}
        busyKey={busyKey}
        onToggle={(key, id, on) => { void toggle(key, id, on) }}
      />
      {msg && (
        <p
          className="text-sm font-medium px-3 py-2.5 rounded-[10px]"
          role={msg.kind === 'err' ? 'alert' : 'status'}
          style={msg.kind === 'ok' ? { background: 'var(--ok-soft)', color: 'var(--ok)' } : { background: 'var(--err-soft)', color: 'var(--err)' }}
        >
          {msg.text}
        </p>
      )}
    </div>
  )
}
