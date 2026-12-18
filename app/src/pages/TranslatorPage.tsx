import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import {
  TR_LANG_NAMES, TR_STATUS_EN, isTrKeyFormat, trDiff, trLengthWarning, trValidateProposal, trVars,
  type TrCatalogItem, type TrLang, type TrValidation,
} from '@icpe/shared'
import {
  fetchTranslatorOthers, fetchTranslatorView, reopenTranslator, saveTranslatorItem, saveTranslatorNote, submitTranslatorRound,
  type TranslatorItem, type TranslatorRow, type TranslatorView,
} from '../lib/translationsApi'
import { translatorGroupName } from '../lib/translatorGroupNames'

/**
 * Strona tłumacza: `/tlumaczenia/<klucz>` — bez logowania, tajny klucz w adresie (zły / wyłączony → „niedostępne”).
 * Tłumacz przegląda FRAZY SYSTEMOWE w swoim języku i proponuje poprawki; nic nie wchodzi na żywo —
 * propozycje wdraża zespół (panel ▸ Ustawienia ▸ „Tłumaczenia — poprawki od tłumaczy”).
 * Interfejs po angielsku + krótkie teksty w języku tłumacza (celowo tutaj, nie w plikach locale).
 * Propozycje i komentarze są renderowane WYŁĄCZNIE jako tekst (żadnego HTML-a).
 * Poza analityką (`analytics.ts`), `noindex`, bez Referera.
 */

type Native = Record<TrLang, string>
const N = {
  intro: {
    en: '',
    pl: 'Dziękujemy za pomoc! Poniżej są teksty, które system rejestracji pokazuje gościom po polsku (formularz, strona wydarzenia, maile). Popraw to, co jest błędne albo brzmi nienaturalnie. Nie zmieniaj znaczników {{…}} i ${…}. Poprawki pojawią się na stronie dopiero po wdrożeniu przez nasz zespół. Treści wpisane w konkretnym wydarzeniu (opisy, notki o prelegentach) są poza zakresem.',
    it: 'Grazie per l’aiuto! Qui sotto trovi i testi che il sistema di iscrizione mostra agli ospiti in italiano (modulo, pagina dell’evento, messaggi). Correggi ciò che è sbagliato o suona poco naturale. Non modificare i segnaposto {{…}} e ${…}. Le correzioni saranno pubblicate dal nostro team dopo che avrai premuto «Fatto». I testi scritti per un singolo evento (descrizioni, note sui relatori) non sono inclusi.',
    ko: '도와주셔서 감사합니다! 아래는 등록 시스템이 참가자에게 보여 주는 한국어 문구입니다(신청서, 행사 페이지, 이메일 등). 틀리거나 어색한 부분을 고쳐 주세요. {{…}} 와 ${…} 표시는 바꾸거나 지우지 마세요. 수정 내용은 「완료」를 누르신 뒤 저희 팀이 반영해야 사이트에 나타납니다. 특정 행사를 위해 작성된 글(행사 설명, 강사 소개)은 이 목록에 포함되지 않습니다.',
    zh: '感谢您的帮助！以下是报名系统向参加者显示的中文文字（报名表、活动页面、电子邮件等）。请改正有误或不自然的地方。请不要修改或删除 {{…}} 和 ${…} 这类占位符。您点击“完成”后，由我们的团队部署更新，修改才会出现在网站上。为某一活动专门撰写的内容（活动介绍、讲者简介）不在此列表中。',
  } as Native,
  ok: { en: '', pl: 'OK, bez zmian', it: 'OK, nessuna modifica', ko: '확인 — 수정 없음', zh: '无需修改' } as Native,
  done: { en: '', pl: 'Gotowe — przekazuję poprawki', it: 'Fatto — invio le correzioni', ko: '완료 — 수정 사항 제출', zh: '完成 — 提交修改' } as Native,
  proposed: { en: '', pl: 'Proponowana wersja', it: 'Versione proposta', ko: '수정 제안', zh: '建议的修改' } as Native,
  comment: { en: '', pl: 'Komentarz', it: 'Commento', ko: '의견', zh: '备注' } as Native,
  current: { en: '', pl: 'Obecne tłumaczenie', it: 'Traduzione attuale', ko: '현재 번역', zh: '当前译文' } as Native,
  saved: { en: '', pl: 'Zapisano', it: 'Salvato', ko: '저장됨', zh: '已保存' } as Native,
}
const both = (en: string, native: string) => (native ? `${en} · ${native}` : en)

type Filter = 'all' | 'todo' | 'mine' | 'flag' | 'comment'
interface Edit { proposal: string; comment: string; reviewed: boolean }
type SaveState = 'idle' | 'saving' | 'saved' | 'offline' | 'invalid'

const hashKey = (s: string) => { let h = 5381; for (let i = 0; i < s.length; i += 1) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0; return h.toString(36) }
const PAGE = 60

const CSS = `
.tr-root{min-height:100vh;background:var(--bg);color:var(--ink);font-family:'Plus Jakarta Sans',system-ui,sans-serif;padding-bottom:96px}
.tr-wrap{max-width:1040px;margin:0 auto;padding:16px}
.tr-card{background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:16px}
.tr-h1{font-family:Newsreader,serif;font-weight:600;font-size:26px;line-height:1.15}
.tr-muted{color:var(--muted)}.tr-faint{color:var(--faint)}
.tr-chip{display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:700;padding:2px 8px;border-radius:999px;white-space:nowrap}
.tr-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:40px;padding:0 14px;border-radius:12px;font-size:14px;font-weight:600;border:1px solid var(--border);background:var(--surface);color:var(--ink);cursor:pointer}
.tr-btn:disabled{opacity:.5;cursor:default}
.tr-btn--brand{background:var(--brand);border-color:var(--brand);color:#fff}
.tr-btn--cta{background:var(--accent);border-color:var(--accent);color:#fff}
.tr-btn--on{background:var(--brand-soft);border-color:var(--brand);color:var(--brand)}
.tr-input,.tr-area{width:100%;border:1px solid var(--border);background:var(--surface-2);color:var(--ink);border-radius:12px;padding:10px 12px;font-size:16px;line-height:1.45;font-family:inherit}
.tr-area{resize:vertical;min-height:72px}
.tr-input:focus,.tr-area:focus{outline:none;border-color:var(--brand);background:var(--surface)}
.tr-box{border:1px solid var(--border-2);background:var(--surface-2);border-radius:12px;padding:8px 10px;font-size:15px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word}
.tr-lab{font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--faint);margin-bottom:4px}
.tr-row{border-top:1px solid var(--border-2);padding:10px 2px;cursor:pointer}
.tr-row:first-child{border-top:0}
.tr-key{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;color:var(--faint);overflow-wrap:anywhere}
.tr-clamp{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:pre-wrap;overflow-wrap:anywhere}
.tr-grid2{display:grid;grid-template-columns:1fr;gap:10px}
.tr-var{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;background:var(--brand-soft);color:var(--brand);border-radius:6px;padding:1px 6px;overflow-wrap:anywhere}
.tr-del{background:var(--err-soft);color:var(--err);text-decoration:line-through}
.tr-ins{background:var(--ok-soft);color:var(--ok);font-weight:600}
.tr-bar{position:fixed;left:0;right:0;bottom:0;background:var(--surface);border-top:1px solid var(--border);padding:10px 16px calc(10px + env(safe-area-inset-bottom));z-index:20}
.tr-bar>div{max-width:1040px;margin:0 auto;display:flex;align-items:center;justify-content:space-between;gap:12px}
.tr-modal{position:fixed;inset:0;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:16px;z-index:40}
.tr-prog{height:8px;border-radius:8px;background:var(--surface-3);overflow:hidden}
.tr-prog>div{height:100%;background:var(--ok);border-radius:8px;transition:width .3s}
.tr-ghead{display:flex;align-items:center;justify-content:space-between;gap:10px;width:100%;text-align:left;padding:12px 4px;background:none;border:0;color:inherit;cursor:pointer;font:inherit}
html:lang(ko) .tr-root{word-break:keep-all}
@media(min-width:760px){.tr-wrap{padding:28px 24px}.tr-grid2{grid-template-columns:1fr 1fr}.tr-h1{font-size:32px}.tr-card{padding:20px}}
`

function Chip({ bg, fg, children }: { bg: string; fg: string; children: React.ReactNode }) {
  return <span className="tr-chip" style={{ background: `var(${bg})`, color: `var(${fg})` }}>{children}</span>
}
const STATUS_CHIP: Record<string, [string, string]> = {
  DRAFT: ['--brand-soft', '--brand'], SUBMITTED: ['--warn-soft', '--warn'], DEPLOYED: ['--ok-soft', '--ok'], REJECTED: ['--err-soft', '--err'], STALE: ['--err-soft', '--err'],
}

/** Różnica „było → będzie” — wyłącznie tekst. */
function Diff({ before, after }: { before: string; after: string }) {
  const d = trDiff(before, after)
  return (
    <div className="tr-box" data-testid="tr-diff">
      {d.prefix}
      {d.removed && <span className="tr-del">{d.removed}</span>}
      {d.added && <span className="tr-ins">{d.added}</span>}
      {d.suffix}
    </div>
  )
}

const asCatalogItem = (it: TranslatorItem, lang: TrLang): TrCatalogItem => {
  const values: TrCatalogItem['values'] = {}
  if (typeof it.en === 'string') values.en = it.en
  if (typeof it.pl === 'string') values.pl = it.pl
  if (typeof it.cur === 'string') values[lang] = it.cur
  return { id: it.id, kind: it.kind, group: it.group, key: it.kind === 'locale' ? it.label : undefined, values, readonly: it.readonly }
}
const problemText = (v: TrValidation): string => {
  if (v.code === 'VARS') {
    const parts: string[] = []
    if (v.missing.length) parts.push(`missing: ${v.missing.join('  ')}`)
    if (v.extra.length) parts.push(`not allowed: ${v.extra.join('  ')}`)
    return `Not saved — the placeholders must stay exactly as in the original (${parts.join('; ')}). Do not translate, remove or add them.`
  }
  if (v.code === 'TOO_LONG') return 'Not saved — the text is too long.'
  if (v.code === 'CONTROL') return 'Not saved — the text contains characters that cannot be saved.'
  return ''
}

export default function TranslatorPage() {
  const { key = '' } = useParams()
  const [view, setView] = useState<TranslatorView | null>(null)
  const [phase, setPhase] = useState<'loading' | 'gone' | 'error' | 'ready'>('loading')
  const [edits, setEdits] = useState<Record<string, Edit>>({})
  const [rows, setRows] = useState<Record<string, TranslatorRow>>({})
  const [curOverride, setCurOverride] = useState<Record<string, string>>({})
  const [states, setStates] = useState<Record<string, SaveState>>({})
  const [note, setNote] = useState('')
  const [noteState, setNoteState] = useState<SaveState>('idle')
  const [open, setOpen] = useState<string | null>(null)
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(PAGE)
  const [showStaff, setShowStaff] = useState(false)
  const [others, setOthers] = useState<{ langs: string[]; values: Record<string, Record<string, string>> } | null>(null)
  const [showOthers, setShowOthers] = useState(false)
  // Polski (oryginał) jest domyślnie schowany — dla tłumaczy z Włoch, Korei czy Chin to egzotyczny język.
  const [showPl, setShowPl] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const [banner, setBanner] = useState<string | null>(null)
  const [online, setOnline] = useState(true)

  const pending = useRef<Map<string, Edit & { clear?: boolean }>>(new Map())
  const editsRef = useRef<Record<string, Edit>>({})
  editsRef.current = edits
  const timers = useRef<Map<string, number>>(new Map())
  const flushing = useRef(false)
  const storeKey = useMemo(() => `icpe-tr-${hashKey(key)}`, [key])
  const lang = (view?.invite.lang ?? 'en') as TrLang
  const locked = !!view?.invite.locked

  // noindex, bez Referera, tytuł karty, język dokumentu (dobór czcionek CJK) — tylko na czas tej strony.
  useEffect(() => {
    const metas = [['robots', 'noindex, nofollow'], ['referrer', 'no-referrer']].map(([name, content]) => {
      const m = document.createElement('meta')
      m.name = name
      m.content = content
      document.head.appendChild(m)
      return m
    })
    const style = document.createElement('style')
    style.textContent = CSS
    document.head.appendChild(style)
    const prevTitle = document.title
    document.title = 'Translation review — ICPE Mission'
    return () => { metas.forEach((m) => m.remove()); style.remove(); document.title = prevTitle }
  }, [])
  useEffect(() => {
    if (!view) return
    const prev = document.documentElement.lang
    document.documentElement.lang = lang === 'zh' ? 'zh-Hans' : lang
    return () => { document.documentElement.lang = prev }
  }, [view, lang])

  const persist = useCallback(() => {
    try {
      const obj = Object.fromEntries(pending.current)
      if (Object.keys(obj).length) localStorage.setItem(storeKey, JSON.stringify(obj))
      else localStorage.removeItem(storeKey)
    } catch { /* tryb prywatny / brak miejsca — autozapis na serwerze i tak działa */ }
  }, [storeKey])

  const load = useCallback(async () => {
    if (!isTrKeyFormat(key)) { setPhase('gone'); return }
    const r = await fetchTranslatorView(key)
    if (r.kind === 'gone') { setPhase('gone'); return }
    if (r.kind !== 'ok') { setPhase((p) => (p === 'ready' ? p : 'error')); return }
    const v = r.data
    const e: Record<string, Edit> = {}
    for (const [id, row] of Object.entries(v.rows)) if (row.round === null) e[id] = { proposal: row.proposal, comment: row.comment, reviewed: row.reviewed }
    // niewysłane zmiany z poprzedniej wizyty (przerwa w sieci, zamknięta karta)
    if (!v.invite.locked) {
      try {
        const saved = JSON.parse(localStorage.getItem(storeKey) ?? '{}') as Record<string, Edit & { clear?: boolean }>
        for (const [id, p] of Object.entries(saved)) {
          if (!v.items.some((i) => i.id === id) || typeof p?.proposal !== 'string') continue
          pending.current.set(id, p)
          if (p.clear) delete e[id]
          else e[id] = { proposal: p.proposal, comment: String(p.comment ?? ''), reviewed: !!p.reviewed }
        }
      } catch { /* uszkodzony zapis lokalny — pomijamy */ }
    } else {
      pending.current.clear()
      try { localStorage.removeItem(storeKey) } catch { /* nic */ }
    }
    setView(v)
    setRows(v.rows)
    setEdits(e)
    setCurOverride({})
    setNote(v.generalNote)
    setPhase('ready')
  }, [key, storeKey])
  useEffect(() => { void load() }, [load])

  const items = view?.items ?? []
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items])
  const curOf = useCallback((it: TranslatorItem) => curOverride[it.id] ?? it.cur ?? '', [curOverride])

  // ── autozapis ────────────────────────────────────────────────────────────
  const flush = useCallback(async () => {
    if (flushing.current) return
    flushing.current = true
    try {
      for (const id of [...pending.current.keys()]) {
        const p = pending.current.get(id)
        const it = byId.get(id)
        if (!p || !it) { pending.current.delete(id); continue }
        if (!p.clear && p.proposal.trim()) {
          const v = trValidateProposal(asCatalogItem({ ...it, cur: curOf(it) }, lang), lang, p.proposal)
          if (!v.ok && v.code !== 'SAME') { setStates((s) => ({ ...s, [id]: 'invalid' })); continue } // zostaje lokalnie, do poprawy
        }
        setStates((s) => ({ ...s, [id]: 'saving' }))
        const r = await saveTranslatorItem(key, p.clear ? { phraseId: id, clear: true } : { phraseId: id, proposal: p.proposal, comment: p.comment, reviewed: p.reviewed, base: curOf(it) })
        if (pending.current.get(id) !== p) continue // w międzyczasie przyszła nowsza zmiana tej pozycji
        if (r.kind === 'ok') {
          pending.current.delete(id)
          setRows((rs) => { const n = { ...rs }; if (r.data.row) n[id] = r.data.row; else if (n[id]?.round === null) delete n[id]; return n })
          setStates((s) => ({ ...s, [id]: 'saved' }))
          setOnline(true)
        } else if (r.kind === 'gone') {
          setPhase('gone')
          return
        } else if (r.kind === 'refused') {
          if (r.code === 'PHRASE_CHANGED' && typeof r.body.current === 'string') {
            setCurOverride((c) => ({ ...c, [id]: r.body.current as string }))
            setBanner('One of the phrases was updated on the website while you were working. Please check it again — your text is still in the field.')
            setStates((s) => ({ ...s, [id]: 'invalid' }))
            pending.current.delete(id)
          } else if (r.code === 'LOCKED') {
            pending.current.clear()
            void load()
            return
          } else {
            setStates((s) => ({ ...s, [id]: 'invalid' }))
            pending.current.delete(id)
            setBanner(r.message || 'One of the changes could not be saved.')
          }
        } else {
          setStates((s) => ({ ...s, [id]: 'offline' }))
          setOnline(false)
          break // sieć / uśpione API — spróbujemy ponownie za chwilę
        }
      }
    } finally {
      flushing.current = false
      persist()
    }
  }, [byId, curOf, key, lang, load, persist])

  // ponawianie po przerwie w sieci
  useEffect(() => {
    const again = () => { if (pending.current.size) void flush() }
    const h = window.setInterval(again, 6000)
    window.addEventListener('online', again)
    return () => { window.clearInterval(h); window.removeEventListener('online', again) }
  }, [flush])
  useEffect(() => { if (phase === 'ready' && pending.current.size) void flush() }, [phase, flush])
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (pending.current.size && !locked) e.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [locked])

  const change = useCallback((id: string, patch: Partial<Edit> & { clear?: boolean }, now = false) => {
    if (locked) return
    const cur = editsRef.current[id] ?? { proposal: '', comment: '', reviewed: false }
    const next: Edit = patch.clear ? { proposal: '', comment: '', reviewed: false } : { proposal: patch.proposal ?? cur.proposal, comment: patch.comment ?? cur.comment, reviewed: patch.reviewed ?? cur.reviewed }
    const out = { ...editsRef.current }
    if (patch.clear) delete out[id]
    else out[id] = next
    editsRef.current = out
    pending.current.set(id, patch.clear ? { ...next, clear: true } : next)
    setEdits(out)
    persist()
    const t = timers.current.get(id)
    if (t) window.clearTimeout(t)
    timers.current.set(id, window.setTimeout(() => { void flush() }, now ? 0 : 900))
  }, [flush, locked, persist])

  // ── uwaga ogólna ─────────────────────────────────────────────────────────
  const noteTimer = useRef<number | null>(null)
  const changeNote = (text: string) => {
    if (locked) return
    setNote(text)
    setNoteState('saving')
    if (noteTimer.current) window.clearTimeout(noteTimer.current)
    noteTimer.current = window.setTimeout(async () => {
      const r = await saveTranslatorNote(key, text)
      setNoteState(r.kind === 'ok' ? 'saved' : r.kind === 'refused' ? 'invalid' : 'offline')
      if (r.kind === 'gone') setPhase('gone')
    }, 900)
  }

  // ── liczniki i lista ─────────────────────────────────────────────────────
  const stateOf = useCallback((it: TranslatorItem) => {
    const e = edits[it.id]
    const row = rows[it.id]
    const earlier = row && row.round !== null ? row : null
    const fix = !!e?.proposal.trim() || (!!earlier && !!earlier.proposal && earlier.status !== 'REJECTED' && earlier.status !== 'STALE')
    const comment = !!e?.comment.trim() || !!earlier?.comment
    const touched = fix || comment || !!e?.reviewed || !!earlier
    return { e, row, earlier, fix, comment, touched }
  }, [edits, rows])

  const scope = useMemo(() => items.filter((i) => !i.staff && !i.readonly), [items])
  const progress = useMemo(() => {
    let reviewed = 0, fixes = 0, comments = 0
    for (const it of scope) { const s = stateOf(it); if (s.touched) reviewed += 1; if (s.fix) fixes += 1; if (s.comment) comments += 1 }
    return { total: scope.length, reviewed, fixes, comments }
  }, [scope, stateOf])
  const draftSummary = useMemo(() => {
    let fixes = 0, comments = 0, stale = 0, invalid = 0
    for (const it of items) {
      const e = edits[it.id]
      if (!e) continue
      if (e.proposal.trim()) {
        if (states[it.id] === 'invalid') invalid += 1
        else if (rows[it.id]?.round === null && rows[it.id]?.status === 'STALE' && rows[it.id]?.base !== curOf(it)) stale += 1
        else fixes += 1
      }
      if (e.comment.trim()) comments += 1
    }
    return { fixes, comments, stale, invalid }
  }, [items, edits, states, rows, curOf])

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter((it) => {
      if (it.staff && !showStaff) return false
      const s = stateOf(it)
      if (filter === 'todo' && (s.touched || it.readonly)) return false
      if (filter === 'mine' && !s.fix) return false
      if (filter === 'flag' && it.attention === undefined) return false
      if (filter === 'comment' && !s.comment) return false
      if (!q) return true
      return [it.label, it.en, it.pl, curOf(it), s.e?.proposal, s.e?.comment].some((t) => typeof t === 'string' && t.toLowerCase().includes(q))
    })
  }, [items, query, filter, showStaff, stateOf, curOf])
  const flat = filter !== 'all' || !!query.trim()
  const grouped = useMemo(() => {
    const m = new Map<string, TranslatorItem[]>()
    for (const it of visible) { if (!m.has(it.group)) m.set(it.group, []); (m.get(it.group) as TranslatorItem[]).push(it) }
    return [...m.entries()].sort((a, b) => (view?.groups[a[0]]?.order ?? 0) - (view?.groups[b[0]]?.order ?? 0))
  }, [visible, view])
  const pinned = useMemo(() => (flat ? [] : visible.filter((i) => i.attention !== undefined)), [flat, visible])
  useEffect(() => { setLimit(PAGE) }, [filter, query])

  const toggleOthers = () => {
    const next = !showOthers
    setShowOthers(next)
    if (next && !others) void fetchTranslatorOthers(key).then((r) => { if (r.kind === 'ok') setOthers(r.data) })
  }

  const submit = async () => {
    setBusy(true)
    await flush()
    if (noteTimer.current) { window.clearTimeout(noteTimer.current); await saveTranslatorNote(key, note) }
    if (pending.current.size && draftSummary.invalid === 0) { setBusy(false); setBanner('Some changes have not reached the server yet (no connection). Please try again in a moment.'); setConfirm(false); return }
    const r = await submitTranslatorRound(key)
    setBusy(false)
    setConfirm(false)
    if (r.kind === 'ok') { setBanner(null); await load(); window.scrollTo({ top: 0 }) }
    else if (r.kind === 'gone') setPhase('gone')
    else setBanner(r.kind === 'refused' ? r.message : 'Could not hand in your corrections — no connection. Your work is saved; please try again in a moment.')
  }
  const reopen = async () => {
    setBusy(true)
    const r = await reopenTranslator(key)
    setBusy(false)
    if (r.kind === 'ok') await load()
    else if (r.kind === 'gone') setPhase('gone')
    else setBanner('Could not reopen — please try again in a moment.')
  }

  // ── ekrany stanu ─────────────────────────────────────────────────────────
  if (phase !== 'ready' || !view) {
    return (
      <div className="tr-root">
        <div className="tr-wrap" style={{ paddingTop: 80, textAlign: 'center' }}>
          {phase === 'loading' && <p className="tr-muted">Loading… (the first load can take up to a minute)</p>}
          {phase === 'gone' && (
            <div className="tr-card" data-testid="tr-gone">
              <p className="tr-h1">This page is not available</p>
              <p className="tr-muted" style={{ marginTop: 8 }}>The link is incorrect or has been switched off. Please ask the person who sent it to you for a new one.</p>
            </div>
          )}
          {phase === 'error' && (
            <div className="tr-card">
              <p className="tr-h1">No connection</p>
              <p className="tr-muted" style={{ margin: '8px 0 14px' }}>The server did not answer. Your work is safe — please try again.</p>
              <button className="tr-btn tr-btn--brand" onClick={() => { setPhase('loading'); void load() }}>Try again</button>
            </div>
          )}
        </div>
      </div>
    )
  }

  const names = TR_LANG_NAMES[lang]
  const pct = progress.total ? Math.round((progress.reviewed / progress.total) * 100) : 0
  const anyUnsaved = Object.values(states).some((s) => s === 'offline') || !online

  const renderItem = (it: TranslatorItem) => {
    const s = stateOf(it)
    const isOpen = open === it.id
    const cur = curOf(it)
    const e = s.e ?? { proposal: '', comment: '', reviewed: false }
    const item = asCatalogItem({ ...it, cur }, lang)
    const proposal = e.proposal
    const v = proposal.trim() ? trValidateProposal(item, lang, proposal) : null
    const invalid = !!v && !v.ok && v.code !== 'SAME'
    const st = states[it.id]
    const draftRow = s.row && s.row.round === null ? s.row : null
    const staleDraft = !!draftRow && !!draftRow.proposal && draftRow.base !== cur
    const lengthWarn = proposal.trim() && !invalid ? trLengthWarning(item, proposal) : null
    const vars = trVars(it.kind === 'locale' ? (it.en ?? cur) : cur)
    return (
      <div key={it.id} className="tr-row" data-testid="tr-item" data-id={it.id} onClick={() => { if (!isOpen) setOpen(it.id) }} style={isOpen ? { cursor: 'default', background: 'var(--surface-2)', borderRadius: 12, padding: 12, margin: '6px 0' } : undefined}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
          <div className="tr-key">{it.label}{it.occ ? ` · used ${it.occ}×` : ''}</div>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {it.attention !== undefined && <Chip bg="--warn-soft" fg="--warn">please check</Chip>}
            {it.staff && <Chip bg="--surface-3" fg="--muted">out of scope</Chip>}
            {invalid && <Chip bg="--err-soft" fg="--err">not saved</Chip>}
            {!invalid && e.proposal.trim() && <Chip bg="--brand-soft" fg="--brand">corrected</Chip>}
            {(e.comment.trim() || s.earlier?.comment) && <Chip bg="--surface-3" fg="--muted">comment</Chip>}
            {!e.proposal.trim() && e.reviewed && <Chip bg="--ok-soft" fg="--ok">✓ OK</Chip>}
            {s.earlier && <Chip bg={STATUS_CHIP[s.earlier.status][0]} fg={STATUS_CHIP[s.earlier.status][1]}>{TR_STATUS_EN[s.earlier.status]}</Chip>}
            {staleDraft && <Chip bg="--err-soft" fg="--err">phrase changed</Chip>}
          </div>
        </div>
        {!isOpen && (
          <div className="tr-grid2" style={{ marginTop: 4 }}>
            <div className="tr-clamp tr-muted" style={{ fontSize: 14 }}>{it.en ?? it.pl ?? ''}</div>
            <div className="tr-clamp" style={{ fontSize: 15 }}>{e.proposal.trim() ? e.proposal : cur}</div>
          </div>
        )}
        {isOpen && (
          <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 10 }} data-testid="tr-editor">
            <div className="tr-muted" style={{ fontSize: 13 }}>
              <b>Where:</b> {view.groups[it.group]?.en}{translatorGroupName(it.group, lang) ? <span className="tr-faint" lang={lang}> / {translatorGroupName(it.group, lang)}</span> : null}
              {it.occ ? <> — this text appears {it.occ} times; your change will apply to all of them.</> : null}
            </div>
            {it.attention !== undefined && (
              <div className="tr-box" style={{ background: 'var(--warn-soft)', borderColor: 'var(--warn)' }} data-testid="tr-attention">
                <b>Please look at this one carefully.</b>{it.attention ? ` ${it.attention}` : ''}
              </div>
            )}
            <div className={showPl || it.en == null ? 'tr-grid2' : undefined}>
              <div><div className="tr-lab">English (pattern)</div><div className="tr-box" lang="en">{it.en ?? '—'}</div></div>
              {(showPl || it.en == null) && <div data-testid="tr-pl"><div className="tr-lab">Polish (original)</div><div className="tr-box" lang="pl">{it.pl ?? '—'}</div></div>}
            </div>
            {showOthers && others && others.values[it.id] && (
              <div className="tr-grid2">
                {others.langs.filter((l) => others.values[it.id][l]).map((l) => (
                  <div key={l}><div className="tr-lab">{l.toUpperCase()}</div><div className="tr-box" lang={l === 'zh' ? 'zh-Hans' : l}>{others.values[it.id][l]}</div></div>
                ))}
              </div>
            )}
            <div>
              <div className="tr-lab">{both('Current translation', N.current[lang])}</div>
              <div className="tr-box" data-testid="tr-current">{cur || <span className="tr-faint">(no text in {names.en} yet — the English text is shown to guests)</span>}</div>
            </div>
            {vars.length > 0 && (
              <div style={{ fontSize: 13 }} className="tr-muted">Keep these placeholders unchanged: {vars.map((x) => <span key={x} className="tr-var" style={{ marginRight: 4 }}>{x}</span>)}</div>
            )}
            {s.earlier && (
              <div className="tr-box" data-testid="tr-earlier">
                <div className="tr-lab">Your earlier suggestion — round {s.earlier.round} · {TR_STATUS_EN[s.earlier.status]}</div>
                {s.earlier.proposal && <div>{s.earlier.proposal}</div>}
                {s.earlier.comment && <div className="tr-muted" style={{ fontSize: 13, marginTop: 4 }}>Comment: {s.earlier.comment}</div>}
                {s.earlier.status === 'REJECTED' && s.earlier.rejectReason && <div style={{ color: 'var(--err)', fontSize: 13, marginTop: 4 }}>Declined by the team: {s.earlier.rejectReason}</div>}
                {s.earlier.status === 'STALE' && <div style={{ color: 'var(--err)', fontSize: 13, marginTop: 4 }}>The phrase has changed since then — if it still needs a correction, please suggest it again below.</div>}
              </div>
            )}
            {it.readonly ? (
              <p className="tr-muted" style={{ fontSize: 13 }}>This item is a list and cannot be edited here — if something is wrong, please describe it in the comment.</p>
            ) : (
              <div>
                <div className="tr-lab">{both('Proposed version (leave empty = no change)', N.proposed[lang])}</div>
                <textarea
                  className="tr-area" data-testid="tr-proposal" value={proposal} disabled={locked} maxLength={view.limits.text + 200} rows={Math.min(8, Math.max(2, Math.ceil((proposal || cur).length / 60)))}
                  onChange={(ev) => change(it.id, { proposal: ev.target.value, reviewed: false })}
                  style={invalid ? { borderColor: 'var(--err)' } : undefined}
                />
                {!locked && !proposal && cur && (
                  <button className="tr-btn" style={{ minHeight: 32, fontSize: 12, marginTop: 6 }} onClick={() => change(it.id, { proposal: cur, reviewed: false })}>Copy the current text into the field to edit it</button>
                )}
                {invalid && v && <p data-testid="tr-problem" style={{ color: 'var(--err)', fontSize: 13, marginTop: 6 }}>{problemText(v)}</p>}
                {staleDraft && !invalid && (
                  <div className="tr-box" style={{ marginTop: 6, background: 'var(--err-soft)', borderColor: 'var(--err)' }} data-testid="tr-stale">
                    The phrase was changed on the website after you wrote this suggestion (it was: “{draftRow?.base}”). Please check your text against the new version.
                    {!locked && <div><button className="tr-btn" style={{ minHeight: 32, fontSize: 12, marginTop: 6 }} onClick={() => change(it.id, { proposal }, true)}>My suggestion is still right — keep it</button></div>}
                  </div>
                )}
                {lengthWarn && <p data-testid="tr-length" style={{ color: 'var(--warn)', fontSize: 13, marginTop: 6 }}>This is a button label and your text is much longer than the English one — it may not fit on a phone. You can still save it.</p>}
                {proposal.trim() && !invalid && proposal !== cur && (
                  <div style={{ marginTop: 8 }}><div className="tr-lab">Was → will be</div><Diff before={cur} after={proposal} /></div>
                )}
              </div>
            )}
            <div>
              <div className="tr-lab">{both('Comment for the team (optional, in English if possible)', N.comment[lang])}</div>
              <textarea className="tr-area" data-testid="tr-comment" style={{ minHeight: 48 }} rows={2} value={e.comment} disabled={locked} maxLength={view.limits.comment} onChange={(ev) => change(it.id, { comment: ev.target.value })} />
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              {!locked && !it.readonly && (
                <button className={`tr-btn ${e.reviewed && !proposal.trim() ? 'tr-btn--on' : ''}`} data-testid="tr-ok" onClick={() => { change(it.id, { proposal: '', reviewed: true }, true); setOpen(null) }}>
                  ✓ {both('OK — no change', N.ok[lang])}
                </button>
              )}
              {!locked && (e.proposal || e.comment || e.reviewed) && (
                <button className="tr-btn" data-testid="tr-undo" onClick={() => change(it.id, { clear: true }, true)}>Undo my correction</button>
              )}
              <button className="tr-btn" onClick={() => setOpen(null)}>Close</button>
              <span style={{ fontSize: 12 }} className="tr-muted" data-testid="tr-save-state">
                {st === 'saving' && 'Saving…'}
                {st === 'saved' && `✓ ${both('Saved', N.saved[lang])}`}
                {st === 'offline' && 'No connection — will be saved automatically when you are back online.'}
              </span>
            </div>
          </div>
        )}
      </div>
    )
  }

  const filters: Array<[Filter, string]> = [['all', 'All'], ['todo', 'Not reviewed yet'], ['mine', 'Corrected by me'], ['flag', 'Please check'], ['comment', 'With a comment']]
  return (
    <div className="tr-root">
      <div className="tr-wrap" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div className="tr-card" data-testid="tr-header">
          <p className="tr-lab">ICPE Mission — registration system</p>
          <h1 className="tr-h1">Translation review: {names.en}{names.native !== names.en ? ` · ${names.native}` : ''}</h1>
          <p className="tr-muted" style={{ marginTop: 4 }}>{view.invite.name ? `Hello, ${view.invite.name}! ` : ''}Thank you for your help.</p>
          <div style={{ marginTop: 12 }}>
            <div className="tr-prog"><div style={{ width: `${pct}%` }} /></div>
            <p style={{ fontSize: 14, marginTop: 6 }} data-testid="tr-progress">
              Reviewed <b>{progress.reviewed}</b> of <b>{progress.total}</b> · corrections: <b>{progress.fixes}</b> · comments: <b>{progress.comments}</b>
            </p>
          </div>
          <details style={{ marginTop: 10 }} open={!locked && progress.reviewed < 5}>
            <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 14 }}>How it works</summary>
            <div style={{ fontSize: 14, lineHeight: 1.55, marginTop: 8 }} data-testid="tr-instructions">
              <p>Below are the texts our registration system shows to guests in {names.en} — the registration form, the event page, e-mails, payment and room messages. Please read them and correct anything that is wrong or sounds unnatural.</p>
              <ul style={{ paddingLeft: 18, listStyle: 'disc', marginTop: 6 }}>
                <li>Tap a phrase to open it. If it is fine, press <b>“OK — no change”</b>. If not, write your version in <b>“Proposed version”</b>.</li>
                <li>Do <b>not</b> change, translate or remove placeholders such as <span className="tr-var">{'{{name}}'}</span> or <span className="tr-var">{'${amount}'}</span> — the system replaces them with real data. A version with a missing placeholder cannot be saved.</li>
                <li>Use the comment field for doubts or explanations.</li>
                <li>Everything is saved automatically. You can come back to this link at any time, also on your phone, and continue over several days.</li>
                <li>Your corrections do <b>not</b> appear on the website immediately — our team deploys them after you press <b>“Done — hand in corrections”</b>.</li>
                <li>Out of scope: texts written for one particular event (descriptions, speaker notes, programme) — they are not on this list.</li>
                <li>Please keep this link to yourself.</li>
              </ul>
              {N.intro[lang] && <p lang={lang === 'zh' ? 'zh-Hans' : lang} style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border-2)' }}>{N.intro[lang]}</p>}
            </div>
          </details>
        </div>

        {locked && (
          <div className="tr-card" style={{ borderColor: 'var(--ok)', background: 'var(--ok-soft)' }} data-testid="tr-locked">
            <p style={{ fontWeight: 700 }}>Thank you — your corrections have been handed in.</p>
            <p style={{ fontSize: 14, marginTop: 4 }}>The page is now read-only. The team will deploy the changes; this page will then show them as “live”. Found something else? Reopen the page and hand in another round.</p>
            <button className="tr-btn" style={{ marginTop: 10 }} disabled={busy} onClick={() => void reopen()} data-testid="tr-reopen">Reopen and continue</button>
          </div>
        )}
        {view.rounds.length > 0 && (
          <div className="tr-card" data-testid="tr-rounds">
            <p className="tr-lab">Your rounds</p>
            {view.rounds.map((r) => (
              <p key={r.no} style={{ fontSize: 14, marginTop: 4 }}>
                Round {r.no} — {new Date(r.submittedAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })} — corrections: {r.fixes}, comments: {r.comments}{r.generalNote ? ', general note' : ''} — {r.status === 'DEPLOYED' ? <Chip bg="--ok-soft" fg="--ok">live</Chip> : <Chip bg="--warn-soft" fg="--warn">waiting for deployment</Chip>}
              </p>
            ))}
          </div>
        )}
        {banner && (
          <div className="tr-card" style={{ borderColor: 'var(--warn)', background: 'var(--warn-soft)', fontSize: 14 }} data-testid="tr-banner">
            {banner} <button className="tr-btn" style={{ minHeight: 28, fontSize: 12, marginLeft: 8 }} onClick={() => setBanner(null)}>OK</button>
          </div>
        )}

        <div className="tr-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <input className="tr-input" type="search" placeholder="Search in English or your language…" value={query} onChange={(e) => setQuery(e.target.value)} data-testid="tr-search" />
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {filters.map(([id, label]) => (
              <button key={id} className={`tr-btn ${filter === id ? 'tr-btn--on' : ''}`} style={{ minHeight: 34, fontSize: 13 }} onClick={() => setFilter(id)} data-testid={`tr-filter-${id}`}>{label}</button>
            ))}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 13 }} className="tr-muted">
            <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={showOthers} onChange={toggleOthers} data-testid="tr-others" /> Show the other languages too (IT / KO / ZH)</label>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={showPl} onChange={() => setShowPl((v) => !v)} data-testid="tr-show-pl" /> Show the Polish original</label>
            {items.some((i) => i.staff) && (
              <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={showStaff} onChange={() => setShowStaff((v) => !v)} data-testid="tr-staff" /> Show staff-only screens (out of scope)</label>
            )}
          </div>
        </div>

        {pinned.length > 0 && (
          <div className="tr-card" style={{ borderColor: 'var(--warn)' }} data-testid="tr-pinned">
            <p style={{ fontWeight: 700 }}>Please check these first ({pinned.length})</p>
            <p className="tr-muted" style={{ fontSize: 13, marginBottom: 4 }}>Places where we were not sure — your opinion matters most here.</p>
            {pinned.map(renderItem)}
          </div>
        )}

        {flat ? (
          <div className="tr-card" data-testid="tr-flat">
            <p className="tr-muted" style={{ fontSize: 13 }}>{visible.length} {visible.length === 1 ? 'phrase' : 'phrases'}</p>
            {visible.slice(0, limit).map(renderItem)}
            {visible.length > limit && <button className="tr-btn" style={{ marginTop: 10 }} onClick={() => setLimit((l) => l + PAGE)}>Show more ({visible.length - limit} left)</button>}
            {visible.length === 0 && <p className="tr-muted" style={{ padding: '14px 0' }}>Nothing here.</p>}
          </div>
        ) : (
          grouped.map(([g, list]) => {
            const isOpen = openGroups.has(g)
            const done = list.filter((i) => stateOf(i).touched).length
            return (
              <div key={g} className="tr-card" style={{ padding: '4px 14px' }} data-testid="tr-group">
                <button className="tr-ghead" onClick={() => setOpenGroups((s) => { const n = new Set(s); if (n.has(g)) n.delete(g); else n.add(g); return n })}>
                  <span>
                    <span style={{ fontWeight: 700 }}>{view.groups[g]?.en}</span>
                    {translatorGroupName(g, lang) && <span className="tr-faint" lang={lang} style={{ display: 'block', fontSize: 12 }}>{translatorGroupName(g, lang)}</span>}
                  </span>
                  <span style={{ whiteSpace: 'nowrap', fontSize: 13 }} className={done === list.length ? '' : 'tr-muted'}>
                    {done === list.length ? <Chip bg="--ok-soft" fg="--ok">✓ {done}/{list.length}</Chip> : `${done}/${list.length}`} {isOpen ? '▾' : '▸'}
                  </span>
                </button>
                {isOpen && <div style={{ paddingBottom: 8 }}>{list.map(renderItem)}</div>}
              </div>
            )
          })
        )}

        <div className="tr-card" data-testid="tr-note">
          <p style={{ fontWeight: 700 }}>General note for the team</p>
          <p className="tr-muted" style={{ fontSize: 13, margin: '2px 0 8px' }}>Anything that does not belong to one particular phrase — a term used inconsistently, the tone, something missing.</p>
          <textarea className="tr-area" rows={4} value={note} disabled={locked} maxLength={view.limits.note} onChange={(e) => changeNote(e.target.value)} placeholder={locked ? '' : 'Optional'} data-testid="tr-note-input" />
          <p style={{ fontSize: 12, minHeight: 16 }} className="tr-muted">{noteState === 'saving' ? 'Saving…' : noteState === 'saved' ? '✓ Saved' : noteState === 'offline' ? 'No connection — not saved yet.' : noteState === 'invalid' ? 'Could not be saved (too long?).' : ''}</p>
        </div>
      </div>

      {!locked && (
        <div className="tr-bar">
          <div>
            <span style={{ fontSize: 13 }} className="tr-muted" data-testid="tr-bar-state">
              {anyUnsaved ? 'No connection — your changes are kept on this device and will be sent automatically.' : `${progress.reviewed}/${progress.total} reviewed · ${draftSummary.fixes} to hand in`}
            </span>
            <button className="tr-btn tr-btn--cta" onClick={() => setConfirm(true)} data-testid="tr-done" style={{ flex: 'none' }}>
              <span>Done — hand in{N.done[lang] ? <span style={{ display: 'block', fontSize: 11, fontWeight: 500 }}>{N.done[lang]}</span> : ' corrections'}</span>
            </button>
          </div>
        </div>
      )}

      {confirm && (
        <div className="tr-modal" onClick={() => { if (!busy) setConfirm(false) }}>
          <div className="tr-card" style={{ maxWidth: 440, width: '100%' }} onClick={(e) => e.stopPropagation()} data-testid="tr-confirm">
            <p className="tr-h1" style={{ fontSize: 22 }}>Hand in your corrections?</p>
            <ul style={{ fontSize: 15, margin: '10px 0', paddingLeft: 18, listStyle: 'disc' }}>
              <li>Corrections: <b>{draftSummary.fixes}</b></li>
              <li>Comments: <b>{draftSummary.comments}</b></li>
              <li>General note: <b>{note.trim() ? 'yes' : 'no'}</b></li>
              {draftSummary.stale > 0 && <li style={{ color: 'var(--err)' }}>{draftSummary.stale} suggestion(s) refer to phrases that have changed — they will stay here for you to check and will not be handed in.</li>}
              {draftSummary.invalid > 0 && <li style={{ color: 'var(--err)' }}>{draftSummary.invalid} suggestion(s) could not be saved (placeholders) and will not be handed in.</li>}
            </ul>
            <p className="tr-muted" style={{ fontSize: 13 }}>The team will be notified. The page becomes read-only; you can reopen it later and hand in another round.</p>
            <div style={{ display: 'flex', gap: 8, marginTop: 14, justifyContent: 'flex-end' }}>
              <button className="tr-btn" disabled={busy} onClick={() => setConfirm(false)}>Not yet</button>
              <button className="tr-btn tr-btn--cta" disabled={busy} onClick={() => void submit()} data-testid="tr-confirm-yes">{busy ? 'Sending…' : 'Yes, hand in'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
