import { useCallback, useEffect, useMemo, useState } from 'react'
import { Download, ExternalLink, RefreshCw, Search, Trash2 } from 'lucide-react'
import Button from '@/components/ui/Button'
import Badge from '@/components/ui/Badge'
import ConfirmDialog from '@/components/admin/ConfirmDialog'
import {
  deleteBookSubscriber, downloadBookSubscribersCsv, getBookSubscribers,
  type BookSubscriber, type BookSubscriberStatus, type BookSubscribersList,
} from '@/lib/bookNewsletter'

/**
 * Panel ▸ „icpebook admin”: lista mailowa strony książki icpebook.org.
 * Zapis z formularza „Join the email community” → mail z linkiem → potwierdzony (double opt-in).
 * Tu: liczniki, lista z filtrem i wyszukiwaniem, CSV potwierdzonych, usuwanie na prośbę (RODO).
 */

type Filter = 'ALL' | BookSubscriberStatus

const STATUS_LABEL: Record<BookSubscriberStatus, string> = {
  CONFIRMED: 'Potwierdzony',
  PENDING: 'Czeka na potwierdzenie',
  UNSUBSCRIBED: 'Wypisany',
}
const STATUS_VARIANT: Record<BookSubscriberStatus, 'ok' | 'warn' | 'muted'> = {
  CONFIRMED: 'ok',
  PENDING: 'warn',
  UNSUBSCRIBED: 'muted',
}
const LANG_LABEL: Record<string, string> = { en: 'angielski', pl: 'polski', it: 'włoski', es: 'hiszpański' }

function when(iso?: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const card: React.CSSProperties = { background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: '0 2px 12px rgba(0,0,0,0.06)' }

export default function IcpebookScreen() {
  const [data, setData] = useState<BookSubscribersList | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState<Filter>('ALL')
  const [query, setQuery] = useState('')
  const [toDelete, setToDelete] = useState<BookSubscriber | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [csvBusy, setCsvBusy] = useState(false)

  const load = useCallback(() => {
    setLoading(true)
    setError(null)
    getBookSubscribers()
      .then(setData)
      .catch((e: Error) => setError(e.message || 'Nie udało się pobrać listy.'))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => { load() }, [load])

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (data?.rows ?? []).filter((r) =>
      (filter === 'ALL' || r.status === filter) &&
      (!q || r.email.toLowerCase().includes(q) || r.firstName.toLowerCase().includes(q)))
  }, [data, filter, query])

  async function handleCsv() {
    setCsvBusy(true)
    try {
      await downloadBookSubscribersCsv()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setCsvBusy(false)
    }
  }

  async function handleDelete() {
    if (!toDelete) return
    setDeleting(true)
    setDeleteError(null)
    try {
      await deleteBookSubscriber(toDelete.id)
      setToDelete(null)
      load()
    } catch (e) {
      setDeleteError((e as Error).message || 'Nie udało się usunąć.')
    } finally {
      setDeleting(false)
    }
  }

  const total = data ? data.rows.length : 0
  const tiles: Array<{ id: Filter; label: string; value: number | string; hint: string }> = [
    { id: 'CONFIRMED', label: 'Potwierdzeni', value: data?.confirmed ?? '–', hint: 'kliknęli link w mailu — to jest lista do wysyłki' },
    { id: 'PENDING', label: 'Czekają na potwierdzenie', value: data?.pending ?? '–', hint: 'zapisali się, ale nie kliknęli jeszcze linku' },
    { id: 'UNSUBSCRIBED', label: 'Wypisani', value: data?.unsubscribed ?? '–', hint: 'wypisali się linkiem z maila' },
  ]

  return (
    <div className="space-y-6" style={{ maxWidth: 1180 }}>
      {/* Liczniki (klik = filtr) */}
      <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
        {tiles.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setFilter(filter === t.id ? 'ALL' : t.id)}
            aria-pressed={filter === t.id}
            className="text-left rounded-[15px] border px-5 py-4 transition-colors"
            style={{ ...card, borderColor: filter === t.id ? 'var(--brand)' : 'var(--border)' }}
          >
            <p className="text-xs font-semibold uppercase tracking-wide" style={{ color: 'var(--faint)' }}>{t.label}</p>
            <p className="text-3xl font-bold mt-1" style={{ color: 'var(--ink)' }}>{t.value}</p>
            <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>{t.hint}</p>
          </button>
        ))}
      </div>

      {/* Narzędzia */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1 p-1 rounded-[12px]" style={{ background: 'var(--surface-2)' }}>
          {([['ALL', 'Wszyscy'], ['CONFIRMED', 'Potwierdzeni'], ['PENDING', 'Czekają'], ['UNSUBSCRIBED', 'Wypisani']] as Array<[Filter, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              aria-pressed={filter === id}
              className="px-3 py-1.5 rounded-[9px] text-sm font-medium"
              style={filter === id ? { background: 'var(--surface)', color: 'var(--brand)', boxShadow: '0 1px 4px rgba(0,0,0,0.08)' } : { color: 'var(--muted)' }}
            >
              {label}{id === 'ALL' && data ? ` (${total})` : ''}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 rounded-[12px] border px-3 h-10 flex-1" style={{ minWidth: 220, maxWidth: 360, borderColor: 'var(--border)', background: 'var(--surface)' }}>
          <Search size={15} style={{ color: 'var(--faint)' }} />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Szukaj: imię lub e-mail"
            className="flex-1 bg-transparent outline-none text-sm"
            style={{ color: 'var(--ink)' }}
          />
        </label>
        <div className="flex items-center gap-2 ml-auto">
          <Button variant="outline" onClick={load} disabled={loading}>
            <RefreshCw size={15} className={loading ? 'animate-spin' : undefined} /> Odśwież
          </Button>
          <Button onClick={() => { void handleCsv() }} disabled={csvBusy || !data?.confirmed}>
            <Download size={15} /> {csvBusy ? 'Pobieram…' : 'Pobierz CSV (potwierdzeni)'}
          </Button>
        </div>
      </div>

      {error && (
        <p className="rounded-[12px] px-4 py-3 text-sm" style={{ background: 'var(--err-soft)', color: 'var(--err)' }}>{error}</p>
      )}

      {/* Tabela */}
      <div className="rounded-[15px] border overflow-hidden" style={card}>
        {data === null ? (
          <p className="px-5 py-8 text-center text-sm" style={{ color: 'var(--faint)' }}>{loading ? 'Ładowanie listy…' : 'Brak danych.'}</p>
        ) : rows.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm" style={{ color: 'var(--faint)' }}>
            {total === 0 ? 'Nikt jeszcze nie zapisał się przez formularz na icpebook.org.' : 'Brak osób dla tego filtra lub wyszukiwania.'}
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" style={{ borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)', background: 'var(--surface-2)' }}>
                  {['Osoba', 'Status', 'Język strony', 'Zapis', 'Potwierdzenie / wypisanie', ''].map((h) => (
                    <th key={h} className="px-4 py-2.5 text-left text-xs font-semibold" style={{ color: 'var(--faint)' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={r.id} style={{ borderBottom: i < rows.length - 1 ? '1px solid var(--border-2)' : undefined, verticalAlign: 'top' }}>
                    <td className="px-4 py-3">
                      <p className="font-medium" style={{ color: 'var(--ink)' }}>{r.firstName}</p>
                      <p className="text-sm" style={{ color: 'var(--muted)', overflowWrap: 'anywhere' }}>{r.email}</p>
                    </td>
                    <td className="px-4 py-3"><Badge variant={STATUS_VARIANT[r.status]}>{STATUS_LABEL[r.status] ?? r.status}</Badge></td>
                    <td className="px-4 py-3" style={{ color: 'var(--muted)' }}>{LANG_LABEL[r.locale] ?? r.locale}</td>
                    <td className="px-4 py-3 whitespace-nowrap" style={{ color: 'var(--muted)' }}>
                      {when(r.createdAt)}
                      {r.status === 'PENDING' && r.lastSentAt && (
                        <span className="block text-xs" style={{ color: 'var(--faint)' }}>mail wysłany {when(r.lastSentAt)}</span>
                      )}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap" style={{ color: 'var(--muted)' }}>
                      {r.status === 'UNSUBSCRIBED' ? (r.unsubscribedAt ? `wypisany ${when(r.unsubscribedAt)}` : 'wypisany') : (when(r.confirmedAt) || '—')}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => { setDeleteError(null); setToDelete(r) }}
                        aria-label={`Usuń ${r.email}`}
                        title="Usuń z listy (RODO)"
                        className="p-2 rounded-[8px] transition-colors hover:bg-[var(--surface-2)]"
                        style={{ color: 'var(--faint)' }}
                      >
                        <Trash2 size={15} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="text-xs space-y-1" style={{ color: 'var(--faint)' }}>
        <p>
          Zapisy pochodzą z formularza „Join the email community” na{' '}
          <a href="https://www.icpebook.org/#newsletter" target="_blank" rel="noreferrer" className="underline inline-flex items-center gap-1">icpebook.org <ExternalLink size={11} /></a>.
          Po zapisie osoba dostaje mail z linkiem — dopiero kliknięcie go potwierdza zapis (double opt-in). Do wysyłki używaj wyłącznie potwierdzonych adresów (plik CSV zawiera tylko je).
        </p>
        <p>„Usuń” kasuje osobę z bazy na stałe — na wypadek prośby o usunięcie danych. Wypisanie linkiem z maila zostawia ślad (status „Wypisany”), żeby nie wysłać do tej osoby nic więcej.</p>
      </div>

      {toDelete && (
        <ConfirmDialog
          title="Usunąć z listy?"
          confirmLabel="Usuń na stałe"
          tone="danger"
          busy={deleting}
          busyLabel="Usuwam…"
          error={deleteError}
          onConfirm={() => { void handleDelete() }}
          onClose={() => setToDelete(null)}
        >
          <p><strong>{toDelete.firstName}</strong> ({toDelete.email}) zostanie usunięty(-a) z bazy na stałe, razem z datami zapisu i zgody. Tego nie da się cofnąć.</p>
          <p className="mt-2">Jeśli ta osoba chce tylko przestać dostawać maile, wystarczy, że kliknie „wypisz się” w mailu.</p>
        </ConfirmDialog>
      )}
    </div>
  )
}
