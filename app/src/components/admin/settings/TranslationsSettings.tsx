import { useCallback, useEffect, useRef, useState } from 'react'
import { Languages, RefreshCw, Copy, Download, Check, AlertTriangle } from 'lucide-react'
import { TR_LANGS, TR_LANG_NAMES, TR_STATUS_PL, trClaudeCommand, trCommentsPl, trDiff, trFixesPl, trParseAttention, type TrLang } from '@icpe/shared'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import {
  createTranslatorInvite, ensureTranslationReadKey, getTranslationRound, getTranslationsOverview, markTranslationRoundDeployed,
  rejectTranslationProposal, rotateTranslatorKey, syncTranslations, translationExportUrl, updateTranslatorInvite,
  type TrInviteAdmin, type TrOverview, type TrRoundAdmin, type TrRoundDetail, type TrRoundRowAdmin,
} from '@/lib/translationsApi'
import pl from '@/locales/pl.json'
import en from '@/locales/en.json'
import it from '@/locales/it.json'
import ko from '@/locales/ko.json'
import zh from '@/locales/zh.json'
import { TRANSLATIONS_CHANGED_EVENT, TRANSLATIONS_HASH } from './TranslationsBadge'

/**
 * Ustawienia ▸ „Tłumaczenia — poprawki od tłumaczy”: zaproszenia tłumaczy (link do skopiowania — system NIE wysyła
 * maila do tłumacza), postęp, tury czekające na wdrożenie, podgląd tury, odrzucanie pojedynczych propozycji,
 * „Kopiuj polecenie dla Claude”, „Pobierz eksport JSON”, „Oznacz turę jako wdrożoną”.
 * Poprawki NIE wchodzą na żywo z tego ekranu — wdraża je asystent przez zmianę plików repo.
 * Teksty tłumaczy są pokazywane wyłącznie jako tekst.
 */

const LOCALES: Record<string, unknown> = { pl, en, it, ko, zh }
/** Wartość klucza w plikach locale TEJ (wdrożonej) wersji frontu. */
function localeValue(lang: string, key: string): string | null {
  let o: unknown = LOCALES[lang]
  for (const part of key.split('.')) {
    if (!o || typeof o !== 'object') return null
    o = (o as Record<string, unknown>)[part]
  }
  return typeof o === 'string' ? o : null
}

const fmt = (iso: string | null) => (iso ? new Date(iso).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—')
const langLabel = (l: string) => (TR_LANGS as readonly string[]).includes(l) ? `${TR_LANG_NAMES[l as TrLang].code} · ${TR_LANG_NAMES[l as TrLang].pl}` : l

function Chip({ tone, children }: { tone: 'ok' | 'warn' | 'err' | 'muted' | 'brand'; children: React.ReactNode }) {
  const map = { ok: ['var(--ok-soft)', 'var(--ok)'], warn: ['var(--warn-soft)', 'var(--warn)'], err: ['var(--err-soft)', 'var(--err)'], muted: ['var(--surface-2)', 'var(--muted)'], brand: ['var(--brand-soft)', 'var(--brand)'] }[tone]
  return <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap" style={{ background: map[0], color: map[1] }}>{children}</span>
}
const STATUS_TONE: Record<string, 'ok' | 'warn' | 'err' | 'muted' | 'brand'> = { DRAFT: 'muted', SUBMITTED: 'warn', DEPLOYED: 'ok', REJECTED: 'err', STALE: 'err' }

/** Wiadomość do tłumacza (po angielsku) — do wklejenia w mailu / komunikatorze. */
export function translatorMessage(name: string, lang: string, link: string): string {
  const language = (TR_LANGS as readonly string[]).includes(lang) ? TR_LANG_NAMES[lang as TrLang].en : lang
  return [
    `Hi ${name || 'there'},`,
    '',
    `Could you help us check the ${language} version of our event registration system (form, event page, e-mails)?`,
    'Here is your personal link — no login needed, it works on a phone too:',
    link,
    '',
    'Just read the phrases and correct anything that is wrong or sounds unnatural. Everything is saved automatically, so you can do it in several sittings.',
    'Please do not change placeholders like {{name}} or ${amount}. When you are finished, press “Done — hand in corrections”.',
    'Please keep the link to yourself.',
    '',
    'Thank you so much!',
  ].join('\n')
}

function Row({ row, busy, onReject, onUndo }: { row: TrRoundRowAdmin; busy: boolean; onReject: (reason: string) => void; onUndo: () => void }) {
  const [asking, setAsking] = useState(false)
  const [reason, setReason] = useState('')
  const d = row.proposal ? trDiff(row.base, row.proposal) : null
  return (
    <div className="py-3" style={{ borderTop: '1px solid var(--border-2)' }} data-testid="tr-admin-row">
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div className="min-w-0">
          <p className="text-[11px] font-mono break-all" style={{ color: 'var(--faint)' }}>{row.phraseId}</p>
          {row.context && <p className="text-xs" style={{ color: 'var(--muted)' }}>{row.context}</p>}
        </div>
        <div className="flex gap-1 flex-wrap">
          {row.conflict && <Chip tone="err">konflikt — inny tłumacz proponuje inaczej</Chip>}
          {row.missing && <Chip tone="err">frazy nie ma już w katalogu</Chip>}
          <Chip tone={STATUS_TONE[row.status] ?? 'muted'}>{TR_STATUS_PL[row.status] ?? row.status}</Chip>
        </div>
      </div>
      {row.en && <p className="text-xs mt-1" style={{ color: 'var(--faint)' }}>EN: {row.en}</p>}
      {row.proposal ? (
        <div className="grid gap-2 mt-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))' }}>
          <div>
            <p className="text-[11px] font-semibold uppercase" style={{ color: 'var(--faint)' }}>Było</p>
            <p className="text-sm whitespace-pre-wrap break-words">{row.base}</p>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase" style={{ color: 'var(--faint)' }}>Propozycja</p>
            <p className="text-sm whitespace-pre-wrap break-words">
              {d?.prefix}
              {d?.removed && <span style={{ background: 'var(--err-soft)', color: 'var(--err)', textDecoration: 'line-through' }}>{d.removed}</span>}
              {d?.added && <span style={{ background: 'var(--ok-soft)', color: 'var(--ok)', fontWeight: 600 }}>{d.added}</span>}
              {d?.suffix}
            </p>
          </div>
        </div>
      ) : (
        <p className="text-sm mt-2" style={{ color: 'var(--muted)' }}>Bez zmiany tekstu — sam komentarz. Obecnie: „{row.base}”</p>
      )}
      {row.comment && <p className="text-sm mt-2 whitespace-pre-wrap break-words"><span className="font-semibold">Komentarz:</span> {row.comment}</p>}
      {row.status === 'STALE' && row.current !== null && row.proposal && <p className="text-xs mt-1" style={{ color: 'var(--err)' }}>Obecnie w katalogu: „{row.current}” {row.rejectReason ? `— ${row.rejectReason}` : ''}</p>}
      {row.status === 'REJECTED' && <p className="text-xs mt-1" style={{ color: 'var(--err)' }}>Powód odrzucenia: {row.rejectReason}</p>}
      {row.others.map((o, n) => (
        <p key={n} className="text-xs mt-1" style={{ color: 'var(--err)' }}>{o.author || 'Inny tłumacz'} ({TR_STATUS_PL[o.status as keyof typeof TR_STATUS_PL] ?? o.status}): „{o.proposal}”</p>
      ))}
      <div className="flex gap-2 flex-wrap items-end mt-2">
        {row.status === 'SUBMITTED' && !asking && <Button size="sm" variant="outline" disabled={busy} onClick={() => setAsking(true)}>Odrzuć…</Button>}
        {row.status === 'SUBMITTED' && asking && (
          <>
            <div style={{ flex: '1 1 220px' }}><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Powód (tłumacz go zobaczy)" /></div>
            <Button size="sm" variant="destructive" disabled={busy || !reason.trim()} onClick={() => { onReject(reason.trim()); setAsking(false); setReason('') }}>Odrzuć propozycję</Button>
            <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>Anuluj</Button>
          </>
        )}
        {row.status === 'REJECTED' && <Button size="sm" variant="outline" disabled={busy} onClick={onUndo}>Cofnij odrzucenie</Button>}
      </div>
    </div>
  )
}

export default function TranslationsSettings() {
  const [data, setData] = useState<TrOverview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState<string | null>(null)
  const [manual, setManual] = useState<{ title: string; text: string } | null>(null)
  const [form, setForm] = useState({ lang: 'it', name: '', email: '' })
  const [detail, setDetail] = useState<TrRoundDetail | null>(null)
  const [attn, setAttn] = useState<{ id: string; text: string } | null>(null)
  const [showDone, setShowDone] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)

  const announce = (n: number) => window.dispatchEvent(new CustomEvent(TRANSLATIONS_CHANGED_EVENT, { detail: n }))

  const load = useCallback(async (withSync = true) => {
    try {
      let ov = await getTranslationsOverview()
      // Front wdraża się sam po pushu, API ręcznie: odsyłamy wartości locale z TEJ wersji frontu —
      // propozycja, której tekst jest już w plikach, zostaje automatycznie oznaczona jako wdrożona.
      if (withSync && ov.pendingLocale.length) {
        const values = ov.pendingLocale
          .map((p) => ({ id: p.id, lang: p.lang, value: localeValue(p.lang, p.id.slice('locale:'.length)) }))
          .filter((v): v is { id: string; lang: string; value: string } => typeof v.value === 'string')
        if (values.length) {
          const r = await syncTranslations(values)
          if (r.deployed || r.stale || r.rounds) ov = await getTranslationsOverview()
        }
      }
      setData(ov)
      setError(null)
      announce(ov.waiting)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }, [])
  useEffect(() => { void load() }, [load])

  // Wejście ze znacznika / z linku w mailu (#tlumaczenia) → przewiń do sekcji.
  useEffect(() => {
    const go = () => { if (window.location.hash === TRANSLATIONS_HASH) rootRef.current?.scrollIntoView({ block: 'start' }) }
    const t = window.setTimeout(go, 150)
    window.addEventListener('hashchange', go)
    return () => { window.clearTimeout(t); window.removeEventListener('hashchange', go) }
  }, [])

  const copy = (id: string, title: string, text: string) => {
    const fallback = () => setManual({ title, text })
    if (!navigator.clipboard?.writeText) { fallback(); return }
    navigator.clipboard.writeText(text).then(() => { setCopied(id); window.setTimeout(() => setCopied((c) => (c === id ? null : c)), 1800) }).catch(fallback)
  }
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try { await fn() } catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)) } finally { setBusy(false) }
  }
  const linkOf = (i: TrInviteAdmin) => `${window.location.origin}${i.path}`

  const create = () => run(async () => {
    await createTranslatorInvite({ lang: form.lang, name: form.name.trim(), email: form.email.trim() || undefined })
    setForm((f) => ({ ...f, name: '', email: '' }))
    await load(false)
  })
  const openRound = (id: string) => run(async () => { setDetail(await getTranslationRound(id)) })
  const refreshDetail = async (id: string) => { setDetail(await getTranslationRound(id)); await load(false) }

  const copyCommand = (r: TrRoundAdmin) => run(async () => {
    const k = await ensureTranslationReadKey(r.id)
    const text = trClaudeCommand({
      roundId: r.id, no: r.no, lang: r.lang, author: r.author || undefined, fixes: r.fixes, comments: r.comments, notes: r.hasNote ? 1 : 0,
      exportUrl: k.exportPath ? translationExportUrl(k.exportPath) : undefined,
    })
    copy(`cmd-${r.id}`, 'Polecenie dla Claude', text)
  })
  const download = (r: TrRoundAdmin) => run(async () => {
    const d = detail && detail.round.id === r.id ? detail : await getTranslationRound(r.id)
    if (!d.export) throw new Error('Eksport niedostępny — API nie ma katalogu fraz.')
    const blob = new Blob([`${JSON.stringify(d.export, null, 2)}\n`], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = d.exportFileName
    document.body.appendChild(a)
    a.click()
    a.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 2000)
  })

  const rounds = data?.rounds ?? []
  const waiting = rounds.filter((r) => r.status === 'WAITING')
  const done = rounds.filter((r) => r.status !== 'WAITING')

  const roundCard = (r: TrRoundAdmin) => {
    const open = detail?.round.id === r.id
    return (
      <div key={r.id} className="rounded-[12px] border p-3" style={{ borderColor: r.status === 'WAITING' ? 'var(--warn)' : 'var(--border)', background: 'var(--surface-2)' }} data-testid="tr-round">
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div className="min-w-0">
            <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
              {langLabel(r.lang)} — {r.author || 'tłumacz'} — tura nr {r.no}
            </p>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              {trFixesPl(r.fixes)}, {trCommentsPl(r.comments)}{r.hasNote ? ', uwaga ogólna' : ''} · zgłoszona {fmt(r.submittedAt)}{r.deployedAt ? ` · wdrożona ${fmt(r.deployedAt)}` : ''}
            </p>
            <p className="text-[11px] font-mono break-all" style={{ color: 'var(--faint)' }}>{r.id}</p>
          </div>
          <Chip tone={r.status === 'WAITING' ? 'warn' : 'ok'}>{r.status === 'WAITING' ? 'czeka na wdrożenie' : 'wdrożona'}</Chip>
        </div>
        <div className="flex gap-2 flex-wrap mt-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => (open ? setDetail(null) : void openRound(r.id))}>{open ? 'Zwiń podgląd' : 'Podgląd tury'}</Button>
          {r.status === 'WAITING' && (
            <Button size="sm" disabled={busy} onClick={() => void copyCommand(r)} data-testid="tr-copy-command">
              {copied === `cmd-${r.id}` ? <><Check size={14} /> Skopiowano</> : <><Copy size={14} /> Kopiuj polecenie dla Claude</>}
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void download(r)} data-testid="tr-download"><Download size={14} /> Pobierz eksport JSON</Button>
          {r.status === 'WAITING' && (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => { if (window.confirm('Oznaczyć tę turę jako wdrożoną? Zgłoszone propozycje dostaną status „wdrożona”, a adres eksportu przestanie działać.')) void run(async () => { await markTranslationRoundDeployed(r.id); setDetail(null); await load(false) }) }}>
              Oznacz turę jako wdrożoną
            </Button>
          )}
        </div>
        {open && detail && (
          <div className="mt-3" data-testid="tr-round-detail">
            {detail.round.generalNote && (
              <div className="rounded-[10px] p-3 mb-2 text-sm whitespace-pre-wrap break-words" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
                <span className="font-semibold">Uwaga ogólna tłumacza:</span> {detail.round.generalNote}
              </div>
            )}
            {detail.rows.length === 0 && <p className="text-sm" style={{ color: 'var(--muted)' }}>Ta tura nie ma pozycji (sama uwaga ogólna).</p>}
            {detail.rows.map((row) => (
              <Row
                key={row.id} row={row} busy={busy}
                onReject={(reason) => void run(async () => { await rejectTranslationProposal(row.id, { reason }); await refreshDetail(r.id) })}
                onUndo={() => void run(async () => { await rejectTranslationProposal(row.id, { undo: true }); await refreshDetail(r.id) })}
              />
            ))}
          </div>
        )}
      </div>
    )
  }

  return (
    <div ref={rootRef} id="tlumaczenia" className="rounded-[15px] border overflow-hidden" style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: '0 2px 12px rgba(0,0,0,0.06)', scrollMarginTop: 12 }} data-testid="translations-settings">
      <div className="px-5 py-3 flex items-center justify-between gap-3" style={{ borderBottom: '1px solid var(--border)' }}>
        <p className="font-bold text-sm flex items-center gap-2" style={{ color: 'var(--ink)' }}><Languages size={16} /> Tłumaczenia — poprawki od tłumaczy</p>
        <div className="flex items-center gap-2">
          {data && data.waiting > 0 && <Chip tone="warn">{data.waiting} {data.waiting === 1 ? 'tura czeka' : 'tur(y) czeka'} na wdrożenie</Chip>}
          <button type="button" onClick={() => void load()} title="Odśwież" style={{ color: 'var(--muted)' }}><RefreshCw size={15} /></button>
        </div>
      </div>
      <div className="px-5 py-4 flex flex-col gap-4">
        <p className="text-xs" style={{ color: 'var(--muted)' }}>
          Zaproś rodzimego użytkownika języka do przejrzenia tekstów systemu (formularz, strona zgłoszenia, strona wydarzenia, maile, nazwy rat, diet i dodatków).
          Tłumacz wchodzi z linku bez logowania i proponuje poprawki. <strong>Poprawki nie wchodzą na żywo</strong> — gdy tłumacz kliknie „Gotowe”, tura pojawi się tutaj;
          skopiuj polecenie i wklej je asystentowi (Claude), który naniesie zmiany w plikach. System nie wysyła maili do tłumaczy — link przekazujesz sam.
          {data && <> Katalog: {data.catalog.total} fraz (interfejs {data.catalog.locale}, maile {data.catalog.mail}, słowniki {data.catalog.shared}){data.catalog.unparsed ? `, nie sparsowano: ${data.catalog.unparsed}` : ''}.</>}
        </p>
        {error && <p className="text-sm flex items-center gap-2" style={{ color: 'var(--err)' }}><AlertTriangle size={15} /> {error}</p>}
        {data && data.catalog.total === 0 && <p className="text-sm" style={{ color: 'var(--err)' }}>API nie ma katalogu fraz (źródło: {data.catalog.source}) — strona tłumacza nie zadziała. Zrób Manual Deploy `icpe-api`.</p>}

        {/* Tury */}
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>Tury czekające na wdrożenie ({waiting.length})</p>
          {waiting.length === 0 && <p className="text-sm" style={{ color: 'var(--muted)' }}>Nic nie czeka.</p>}
          {waiting.map(roundCard)}
          {done.length > 0 && (
            <button type="button" className="text-xs text-left" style={{ color: 'var(--brand)' }} onClick={() => setShowDone((v) => !v)}>{showDone ? 'Ukryj' : 'Pokaż'} wdrożone tury ({done.length})</button>
          )}
          {showDone && done.map(roundCard)}
        </div>

        {/* Zaproszenia */}
        <div className="flex flex-col gap-2">
          <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>Zaproszenia tłumaczy</p>
          {data && data.invites.length === 0 && <p className="text-sm" style={{ color: 'var(--muted)' }}>Nie ma jeszcze zaproszeń.</p>}
          {data?.invites.map((i) => (
            <div key={i.id} className="rounded-[12px] border p-3" style={{ borderColor: 'var(--border)', opacity: i.enabled ? 1 : 0.65 }} data-testid="tr-invite">
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div className="min-w-0">
                  <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>{i.name} <span className="font-normal" style={{ color: 'var(--muted)' }}>— {langLabel(i.lang)}{i.email ? ` · ${i.email}` : ''}</span></p>
                  {(() => {
                    // Stan pracy tłumacza na pierwszy rzut oka: nie otworzył / otworzył / w trakcie (%) / zakończył.
                    const pct = i.progress.total > 0 ? Math.min(100, Math.round((i.progress.reviewed / i.progress.total) * 100)) : 0
                    const started = i.progress.reviewed > 0 || i.progress.fixes > 0 || i.progress.comments > 0 || !!i.drafts
                    const st: { tone: 'ok' | 'warn' | 'muted' | 'brand'; text: string } = i.locked
                      ? { tone: 'ok', text: `Zakończył — oddał turę (${pct}%)` }
                      : started ? { tone: 'brand', text: `W trakcie — ${pct}%` }
                      : i.lastActiveAt ? { tone: 'warn', text: 'Otworzył link, jeszcze nie zaczął' }
                      : { tone: 'muted', text: 'Nie otworzył jeszcze linku' }
                    return (
                      <div className="flex items-center gap-2 flex-wrap my-1" data-testid="tr-invite-state">
                        <Chip tone={st.tone}>{st.text}</Chip>
                        <div className="h-1.5 rounded-full overflow-hidden" style={{ width: 160, background: 'var(--surface-2)' }} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Postęp przeglądu">
                          <div className="h-full rounded-full" style={{ width: `${pct}%`, background: i.locked ? 'var(--ok)' : 'var(--brand)' }} />
                        </div>
                      </div>
                    )
                  })()}
                  <p className="text-xs" style={{ color: 'var(--muted)' }} data-testid="tr-invite-progress">
                    przejrzano {i.progress.reviewed} z {i.progress.total}, poprawek {i.progress.fixes}, komentarzy {i.progress.comments}
                    {i.drafts ? ` · w szkicu: ${i.drafts}` : ''} · tury: {i.rounds} · ostatnio aktywny: {fmt(i.lastActiveAt)}
                  </p>
                </div>
                <div className="flex gap-1 flex-wrap">
                  {i.locked && <Chip tone="ok">oddał turę — strona do odczytu</Chip>}
                  <Chip tone={i.enabled ? 'brand' : 'muted'}>{i.enabled ? 'link działa' : 'wyłączone'}</Chip>
                </div>
              </div>
              <p className="text-[11px] font-mono break-all mt-1" style={{ color: 'var(--faint)' }}>{linkOf(i)}</p>
              <div className="flex gap-2 flex-wrap mt-2">
                <Button size="sm" variant="outline" onClick={() => copy(`link-${i.id}`, 'Link dla tłumacza', linkOf(i))} data-testid="tr-copy-link">{copied === `link-${i.id}` ? 'Skopiowano' : 'Kopiuj link'}</Button>
                <Button size="sm" variant="outline" onClick={() => copy(`msg-${i.id}`, 'Wiadomość dla tłumacza', translatorMessage(i.name, i.lang, linkOf(i)))}>{copied === `msg-${i.id}` ? 'Skopiowano' : 'Kopiuj wiadomość dla tłumacza (EN)'}</Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => { await updateTranslatorInvite(i.id, { enabled: !i.enabled }); await load(false) })}>{i.enabled ? 'Wyłącz' : 'Włącz'}</Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => { if (window.confirm('Wygenerować nowy klucz? Dotychczasowy link przestanie działać (praca tłumacza zostaje).')) void run(async () => { await rotateTranslatorKey(i.id); await load(false) }) }}>Nowy klucz</Button>
                <Button size="sm" variant="ghost" onClick={() => setAttn(attn?.id === i.id ? null : { id: i.id, text: i.attention.map((a) => `${a.id} | ${a.note}`).join('\n') })}>Do szczególnej uwagi ({i.attention.length})</Button>
              </div>
              {attn?.id === i.id && (
                <div className="mt-2 flex flex-col gap-2">
                  <p className="text-xs" style={{ color: 'var(--muted)' }}>Frazy przypięte temu tłumaczowi na górze listy — jedna w wierszu: <code>id frazy | uwaga</code> (id widać na stronie tłumacza i w podglądzie tury, np. <code>locale:summary.title</code>). Lista z pliku <code>docs/25-tlumaczenia-do-uwagi.json</code> jest dodawana automatycznie.</p>
                  <textarea className="w-full rounded-[12px] border px-3 py-2 text-sm font-mono" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)', color: 'var(--ink)', minHeight: 90 }} value={attn.text} onChange={(e) => setAttn({ id: i.id, text: e.target.value })} />
                  <div><Button size="sm" disabled={busy} onClick={() => void run(async () => { await updateTranslatorInvite(i.id, { attention: trParseAttention(attn.text) }); setAttn(null); await load(false) })}>Zapisz listę</Button></div>
                </div>
              )}
            </div>
          ))}
          <div className="rounded-[12px] border p-3 flex flex-col gap-2" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }} data-testid="tr-invite-form">
            <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>Nowe zaproszenie</p>
            <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
              <label className="flex flex-col gap-1.5 text-sm font-medium" style={{ color: 'var(--ink)' }}>
                Język
                <select className="rounded-[12px] border px-3 py-[13px] text-sm" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)', color: 'var(--ink)' }} value={form.lang} onChange={(e) => setForm({ ...form, lang: e.target.value })} data-testid="tr-form-lang">
                  {(['it', 'ko', 'zh', 'en', 'pl'] as const).map((l) => <option key={l} value={l}>{langLabel(l)}</option>)}
                </select>
              </label>
              <Input label="Imię tłumacza" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="np. Anna" data-testid="tr-form-name" />
              <Input label="E-mail (opcjonalnie, tylko do Twojej wiedzy)" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="" />
            </div>
            <div><Button size="sm" disabled={busy || !form.name.trim()} onClick={() => void create()} data-testid="tr-form-create">Utwórz zaproszenie</Button></div>
          </div>
        </div>

        {manual && (
          <div className="rounded-[12px] border p-3" style={{ borderColor: 'var(--warn)', background: 'var(--warn-soft)' }}>
            <p className="text-sm font-semibold">{manual.title} — przeglądarka nie pozwoliła skopiować; zaznacz i skopiuj ręcznie:</p>
            <textarea readOnly className="w-full mt-2 rounded-[10px] border px-3 py-2 text-xs font-mono" style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)', minHeight: 110 }} value={manual.text} onFocus={(e) => e.currentTarget.select()} />
            <Button size="sm" variant="ghost" onClick={() => setManual(null)}>Zamknij</Button>
          </div>
        )}
      </div>
    </div>
  )
}
