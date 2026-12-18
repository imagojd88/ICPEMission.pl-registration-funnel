import { useEffect, useMemo, useRef, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import {
  isLiveKeyFormat, liveAgo, liveCapacityNote, liveFlag, livePeopleLabel, qrMatrix, qrSvgPath, roomLabel,
  type LiveEvent, type LiveLang, type LivePayload,
} from '@icpe/shared'
import { fetchLiveScreen } from '../lib/api'
import { countryName } from '../lib/countries'
import { demoInit, demoPayload, demoTick, type DemoScene, type DemoState } from '../lib/liveDemo'

/**
 * „Ekran na żywo” — strona pokazowa na rzutnik: `/live/<slug>?k=<klucz>`.
 *   ?view=full (domyślnie; 16:9) | compact (wąskie okienko ok. 420 × 720 obok Keynote / w OBS)
 *   ?theme=dark (domyślnie) | light      ?lang=en (domyślnie) | pl
 *   ?demo=1 — dane przykładowe z przeglądarki + niewyłączalny napis DEMO (bez pytania API);
 *             dodatkowo &scene=mid|before|full i &privacy=name|country|off do prób.
 * Wszystko na ekranie pochodzi z odpowiedzi API (już obciętej na serwerze do poziomu prywatności).
 * Skalowanie: cała scena jest w jednostkach `em`, a rozmiar czcionki sceny wynika z okna —
 * nic się nie przewija przy żadnym rozmiarze okna.
 */

const T = {
  en: {
    taken: 'places taken', registered: 'people registered', leftN: (n: number) => `${n} left`,
    paid: 'Paid', registrations: 'Registrations', countries: 'Countries',
    latest: 'Latest sign-ups', paidBadge: 'paid', payment: 'Payment received', newReg: 'New registration',
    recent: (n: number) => `+${n} new ${n === 1 ? 'registration' : 'registrations'} in the last 10 minutes`,
    opensIn: 'Registration opens in', opensAt: 'Opens', waiting: 'Waiting for the first registration…',
    limit: 'Limit reached', stillOpen: 'Sign-ups are still open', fullClosed: 'Full · registration closed', closed: 'Registration closed',
    fullWaitlist: 'Full — waiting list open', waitingN: (n: number) => `On the waiting list: ${n}`,
    register: 'Register', roomsTitle: 'Rooms', roomLeft: (l: number, t: number) => `${l} of ${t} left`, soldOut: 'sold out',
    live: 'live', offline: 'no connection', unavailable: 'This screen is not available', unavailableHint: 'Check the link or turn the live screen on in the admin panel.',
    loading: 'Connecting…', demoNote: 'DEMO · sample data, not real registrations', d: 'days', h: 'hours', m: 'min', s: 'sec', listOff: 'Scan to register',
  },
  pl: {
    taken: 'zajęte miejsca', registered: 'zapisanych osób', leftN: (n: number) => `zostało ${n}`,
    paid: 'Opłacone', registrations: 'Zgłoszenia', countries: 'Kraje',
    latest: 'Ostatnie zgłoszenia', paidBadge: 'opłacone', payment: 'Wpłata zaksięgowana', newReg: 'Nowe zgłoszenie',
    recent: (n: number) => `+${n} ${n === 1 ? 'nowe zgłoszenie' : n % 10 >= 2 && n % 10 <= 4 && !(n % 100 >= 12 && n % 100 <= 14) ? 'nowe zgłoszenia' : 'nowych zgłoszeń'} w ostatnich 10 minutach`,
    opensIn: 'Start zapisów za', opensAt: 'Start', waiting: 'Czekamy na pierwsze zgłoszenie…',
    limit: 'Limit osiągnięty', stillOpen: 'Zapisy nadal otwarte', fullClosed: 'Komplet · zapisy zamknięte', closed: 'Zapisy zamknięte',
    fullWaitlist: 'Komplet — otwarta lista oczekujących', waitingN: (n: number) => `Na liście oczekujących: ${n}`,
    register: 'Zapisz się', roomsTitle: 'Pokoje', roomLeft: (l: number, t: number) => `${l === 1 ? 'został' : l >= 2 && l <= 4 ? 'zostały' : 'zostało'} ${l} z ${t}`, soldOut: 'wyprzedane',
    live: 'na żywo', offline: 'brak połączenia', unavailable: 'Ten ekran jest niedostępny', unavailableHint: 'Sprawdź link albo włącz „Ekran na żywo” w panelu.',
    loading: 'Łączenie…', demoNote: 'DEMO · dane przykładowe, to nie są prawdziwe zgłoszenia', d: 'dni', h: 'godz.', m: 'min', s: 'sek', listOff: 'Zeskanuj, aby się zapisać',
  },
} as const

const CSS = `
.lv-root{position:fixed;inset:0;overflow:hidden;background:var(--bg);color:var(--ink);display:flex;align-items:center;justify-content:center;font-family:'Plus Jakarta Sans',system-ui,sans-serif;user-select:none}
.lv-root.lv-idle{cursor:none}
.lv-stage{position:relative;display:flex;flex-direction:column;overflow:hidden}
.lv-full .lv-stage{width:100em;height:56.25em;font-size:min(1vw,1.7778vh);padding:2.6em 3.2em}
.lv-compact .lv-stage{width:42em;height:72em;font-size:min(calc(100vw / 42),calc(100vh / 72));padding:2.2em 2.4em}
.lv-head{display:flex;align-items:flex-start;justify-content:space-between;gap:2em;flex:none}
.lv-title{font-family:Newsreader,serif;font-weight:600;font-size:2.5em;line-height:1.1;overflow:hidden;display:-webkit-box;-webkit-line-clamp:1;-webkit-box-orient:vertical}
.lv-compact .lv-title{font-size:2.1em;-webkit-line-clamp:2}
.lv-conn{display:flex;align-items:center;gap:.5em;font-size:1.15em;color:var(--faint);white-space:nowrap;flex:none;padding-top:.5em;text-transform:uppercase;letter-spacing:.08em}
.lv-dot{width:.75em;height:.75em;border-radius:50%;background:var(--ok);animation:lv-pulse 2s ease-in-out infinite}
.lv-dot.lv-off{background:var(--warn);animation:none}
.lv-main{flex:1;min-height:0;display:grid;grid-template-columns:56fr 44fr;gap:3.4em;margin-top:1.6em}
.lv-compact .lv-main{display:flex;flex-direction:column;gap:1.3em;margin-top:1.2em}
.lv-left{display:flex;flex-direction:column;min-width:0;min-height:0}
.lv-label{font-size:1.5em;font-weight:700;text-transform:uppercase;letter-spacing:.14em;color:var(--muted)}
.lv-compact .lv-label{font-size:1.3em}
.lv-count{display:flex;align-items:baseline;gap:.12em;font-weight:800;line-height:.92;font-variant-numeric:tabular-nums;letter-spacing:-.03em;margin-top:.03em}
.lv-count b{font-size:14.5em;font-weight:800;color:var(--ink)}
.lv-count span{font-size:5.8em;font-weight:700;color:var(--faint);letter-spacing:-.01em}
.lv-compact .lv-count b{font-size:10em}
.lv-compact .lv-count span{font-size:4em}
.lv-count b.lv-bump{animation:lv-bump .7s ease-out}
.lv-bar{height:2.3em;border-radius:1.2em;background:var(--surface-3);overflow:hidden;margin-top:1.2em;border:1px solid var(--border-2);flex:none}
.lv-compact .lv-bar{height:1.7em;margin-top:.9em}
.lv-fill{height:100%;border-radius:1.2em;background:linear-gradient(90deg,var(--brand),var(--accent));transition:width 1.2s cubic-bezier(.2,.8,.2,1);min-width:.4em}
.lv-fill.lv-fullbar{background:var(--accent)}
.lv-leftrow{display:flex;align-items:baseline;justify-content:space-between;gap:1em;margin-top:.9em}
.lv-leftn{font-size:3.7em;font-weight:800;color:var(--accent);line-height:1;font-variant-numeric:tabular-nums}
.lv-compact .lv-leftn{font-size:3em}
.lv-state{font-size:1.7em;font-weight:700;color:var(--muted);text-align:right}
.lv-compact .lv-state{font-size:1.3em}
.lv-limit{display:inline-block;font-size:3em;font-weight:800;line-height:1.05;color:var(--bg);background:var(--accent);padding:.12em .45em;border-radius:.3em;text-transform:uppercase;letter-spacing:.03em}
.lv-compact .lv-limit{font-size:2.3em}
.lv-stats{display:flex;gap:2.4em;margin-top:1.2em;font-size:1.75em;color:var(--muted);flex:none;flex-wrap:wrap;row-gap:.3em}
.lv-compact .lv-stats{font-size:1.45em;gap:1.3em;margin-top:.9em}
.lv-stats b{color:var(--ink);font-weight:800;font-variant-numeric:tabular-nums;margin-left:.25em}
.lv-recent{margin-top:.8em;font-size:1.7em;font-weight:700;color:var(--ok);flex:none}
.lv-compact .lv-recent{font-size:1.4em;margin-top:.7em}
.lv-rooms{margin-top:auto;display:flex;flex-wrap:wrap;gap:.7em .8em;max-height:7.3em;overflow:hidden;flex:none}
.lv-room{font-size:1.35em;line-height:1.5;padding:.4em .9em;border-radius:.7em;background:var(--surface-2);border:1px solid var(--border);color:var(--ink);white-space:nowrap}
.lv-room b{font-weight:800;margin-left:.5em;color:var(--brand)}
.lv-room.lv-sold{border-color:var(--err);background:var(--err-soft)}
.lv-room.lv-sold span{text-decoration:line-through;color:var(--muted)}
.lv-room.lv-sold b{color:var(--err);text-transform:uppercase;letter-spacing:.06em}
.lv-right{display:flex;flex-direction:column;min-width:0;min-height:0}
.lv-compact .lv-right{flex:1}
/* Kolumna z zawijaniem: wiersz, który się nie mieści, przechodzi do drugiej (uciętej) kolumny — nigdy nie widać połowy wiersza. */
.lv-list{flex:1;min-height:0;overflow:hidden;display:flex;flex-flow:column wrap;align-content:flex-start;gap:.6em 4em;margin-top:.8em}
.lv-compact .lv-list{gap:.5em 4em;margin-top:.5em}
.lv-row{flex:none;width:100%;display:flex;align-items:center;gap:1em;padding:.5em 1.1em;border-radius:1em;background:var(--surface);border:1px solid var(--border);min-width:0}
.lv-compact .lv-row{padding:.42em .9em}
.lv-row.lv-pay{background:var(--ok-soft);border-color:var(--ok)}
.lv-row.lv-new{animation:lv-in .9s cubic-bezier(.2,.9,.2,1)}
.lv-flag{font-size:2.5em;line-height:1;flex:none;width:1.3em;text-align:center}
.lv-compact .lv-flag{font-size:2.1em}
.lv-who{min-width:0;flex:1}
.lv-name{font-size:1.9em;font-weight:800;line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lv-compact .lv-name{font-size:1.75em}
.lv-sub{font-size:1.3em;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:.1em}
.lv-compact .lv-sub{font-size:1.2em}
.lv-ago{font-size:1.3em;color:var(--faint);white-space:nowrap;flex:none;text-align:right}
.lv-compact .lv-ago{font-size:1.1em}
.lv-badge{display:inline-block;font-size:.62em;font-weight:800;color:var(--ok);border:1px solid var(--ok);border-radius:.5em;padding:.05em .45em;margin-left:.6em;vertical-align:.18em;text-transform:uppercase;letter-spacing:.06em}
.lv-empty{flex:1;display:flex;align-items:center;justify-content:center;text-align:center;font-size:1.9em;color:var(--faint);padding:1em}
.lv-foot{flex:none;display:flex;align-items:center;gap:1.4em;margin-top:.8em}
.lv-qr{flex:none;width:9.5em;height:9.5em;background:#fff;border-radius:.8em;padding:.35em}
.lv-compact .lv-qr{width:7.5em;height:7.5em}
.lv-qr svg{width:100%;height:100%;display:block}
.lv-url{min-width:0}
.lv-url small{display:block;font-size:1.3em;font-weight:700;text-transform:uppercase;letter-spacing:.12em;color:var(--muted)}
.lv-url div{font-size:1.65em;font-weight:800;color:var(--brand);overflow-wrap:break-word;line-height:1.2;margin-top:.15em}
.lv-compact .lv-url div{font-size:1.35em}
.lv-big-qr{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1.4em;text-align:center}
.lv-big-qr .lv-qr{width:24em;height:24em}
.lv-compact .lv-big-qr .lv-qr{width:20em;height:20em}
.lv-cd{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:1.2em}
.lv-cd-t{font-size:1.9em;font-weight:700;text-transform:uppercase;letter-spacing:.14em;color:var(--muted)}
.lv-compact .lv-cd-t{font-size:1.5em}
.lv-cd-n{display:flex;gap:1.2em}
.lv-cd-n div{min-width:7.2em;padding:1em .6em;border-radius:1.2em;background:var(--surface);border:1px solid var(--border)}
.lv-compact .lv-cd-n{gap:.7em}
.lv-compact .lv-cd-n div{min-width:6.6em;padding:.8em .3em}
.lv-cd-n b{display:block;font-size:5.6em;font-weight:800;line-height:1;font-variant-numeric:tabular-nums;color:var(--brand)}
.lv-compact .lv-cd-n b{font-size:4.2em}
.lv-cd-n span{display:block;font-size:1.25em;color:var(--muted);margin-top:.5em;text-transform:uppercase;letter-spacing:.1em}
.lv-cd-w{font-size:1.6em;color:var(--muted)}
.lv-msg{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;gap:.8em}
.lv-msg b{font-size:3.2em;font-family:Newsreader,serif;font-weight:600}
.lv-msg span{font-size:1.7em;color:var(--muted);max-width:28em}
.lv-demo{position:absolute;inset:0;pointer-events:none;z-index:50;display:flex;align-items:center;justify-content:center;overflow:hidden}
.lv-demo i{font-style:normal;font-weight:800;font-size:27em;letter-spacing:.06em;color:var(--err);opacity:.2;transform:rotate(-24deg);white-space:nowrap}
.lv-compact .lv-demo i{font-size:15em;transform:rotate(-60deg)}
.lv-isdemo.lv-full .lv-stage{padding-bottom:5.2em}
.lv-isdemo.lv-compact .lv-stage{padding-bottom:4.2em}
.lv-compact .lv-demo-bar{font-size:1.1em}
.lv-compact .lv-demo-tag{font-size:1.5em}
.lv-demo-bar{position:absolute;left:0;right:0;bottom:0;z-index:51;background:var(--err);color:#fff;font-weight:800;text-align:center;font-size:1.5em;padding:.35em 1em;letter-spacing:.06em;text-transform:uppercase}
.lv-demo-tag{position:absolute;top:0;left:50%;transform:translateX(-50%);z-index:51;background:var(--err);color:#fff;font-weight:800;font-size:2.2em;padding:.1em 1em;border-radius:0 0 .5em .5em;letter-spacing:.2em}
@keyframes lv-in{0%{opacity:0;transform:translateY(-1.6em) scale(.96);box-shadow:0 0 0 .35em var(--accent)}55%{opacity:1;transform:none;box-shadow:0 0 0 .35em var(--accent)}100%{box-shadow:0 0 0 0 transparent}}
@keyframes lv-bump{0%{transform:scale(1)}30%{transform:scale(1.06);color:var(--accent)}100%{transform:scale(1)}}
@keyframes lv-pulse{0%,100%{opacity:1}50%{opacity:.35}}
@media (prefers-reduced-motion:reduce){.lv-row.lv-new,.lv-count b.lv-bump,.lv-dot{animation:none}.lv-fill{transition:none}}
`

/** Liczba dochodząca płynnie do nowej wartości (bez skoków wstecz przy pierwszym wczytaniu). */
function useCountUp(value: number): number {
  const [shown, setShown] = useState(value)
  const from = useRef(value)
  useEffect(() => {
    const start = from.current
    if (start === value) return
    const t0 = performance.now()
    const dur = Math.min(1200, 300 + Math.abs(value - start) * 60)
    let raf = 0
    const step = (t: number) => {
      const p = Math.min(1, (t - t0) / dur)
      const v = Math.round(start + (value - start) * (1 - Math.pow(1 - p, 3)))
      from.current = v
      setShown(v)
      if (p < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [value])
  return shown
}

function Qr({ url }: { url: string }) {
  const svg = useMemo(() => {
    const m = qrMatrix(url)
    return m ? qrSvgPath(m, 4) : null
  }, [url])
  if (!svg) return null
  return (
    <div className="lv-qr" aria-label="QR">
      <svg viewBox={`0 0 ${svg.size} ${svg.size}`} shapeRendering="crispEdges" role="img">
        <rect width={svg.size} height={svg.size} fill="#fff" />
        <path d={svg.d} fill="#000" />
      </svg>
    </div>
  )
}

function Row({ ev, lang, now, fresh }: { ev: LiveEvent; lang: LiveLang; now: number; fresh: boolean }) {
  const t = T[lang]
  const country = ev.countryCode ? countryName(ev.countryCode, lang) : ''
  const pay = ev.type === 'payment'
  // Poziom „tylko kraj”: bez imienia — w tytule sam kraj (albo „Nowe zgłoszenie”, gdy kraju brak).
  const title = pay ? t.payment : ev.name ?? (country || t.newReg)
  const sub = pay
    ? [ev.name, country].filter(Boolean).join(' · ')
    : [ev.name ? country : '', livePeopleLabel(ev.people, lang)].filter(Boolean).join(' · ')
  return (
    <div className={`lv-row${pay ? ' lv-pay' : ''}${fresh ? ' lv-new' : ''}`}>
      <div className="lv-flag" aria-hidden="true">{pay ? '✓' : liveFlag(ev.countryCode) || '•'}</div>
      <div className="lv-who">
        <div className="lv-name">
          {title}
          {!pay && ev.paid && <span className="lv-badge">{t.paidBadge}</span>}
        </div>
        {sub && <div className="lv-sub">{sub}</div>}
      </div>
      <div className="lv-ago">{liveAgo(now - new Date(ev.at).getTime(), lang)}</div>
    </div>
  )
}

function Countdown({ target, now, lang, opensLabel }: { target: number; now: number; lang: LiveLang; opensLabel: string }) {
  const t = T[lang]
  const sec = Math.max(0, Math.floor((target - now) / 1000))
  const parts: Array<[number, string]> = [
    [Math.floor(sec / 86400), t.d], [Math.floor((sec % 86400) / 3600), t.h], [Math.floor((sec % 3600) / 60), t.m], [sec % 60, t.s],
  ]
  const shown = parts[0][0] > 0 ? parts : parts.slice(1)
  return (
    <div className="lv-cd" role="timer">
      <div className="lv-cd-t">{t.opensIn}</div>
      <div className="lv-cd-n">
        {shown.map(([v, label]) => (
          <div key={label}><b>{String(v).padStart(2, '0')}</b><span>{label}</span></div>
        ))}
      </div>
      <div className="lv-cd-w">{t.opensAt}: {opensLabel}</div>
    </div>
  )
}

export default function LiveScreen() {
  const { slug = '' } = useParams<{ slug: string }>()
  const [qs] = useSearchParams()
  const key = qs.get('k') ?? ''
  const demo = qs.get('demo') === '1'
  const lang: LiveLang = qs.get('lang') === 'pl' ? 'pl' : 'en'
  const theme = qs.get('theme') === 'light' ? 'light' : 'dark'
  const viewParam = qs.get('view')
  const [autoCompact, setAutoCompact] = useState(() => window.innerWidth < window.innerHeight)
  const compact = viewParam === 'compact' || (viewParam !== 'full' && autoCompact)
  const t = T[lang]

  const [data, setData] = useState<LivePayload | null>(null)
  const [status, setStatus] = useState<'loading' | 'ok' | 'offline' | 'gone'>('loading')
  const [offset, setOffset] = useState(0) // czas serwera − zegar tej przeglądarki
  const [tick, setTick] = useState(() => Date.now())
  const [idle, setIdle] = useState(false)
  const seen = useRef<Set<string> | null>(null)
  const [fresh, setFresh] = useState<Set<string>>(new Set())
  const refetch = useRef<() => void>(() => undefined)

  // Motyw tylko na czas tej strony (bez zapisu w localStorage), tytuł karty, noindex, bez Referera.
  useEffect(() => {
    const root = document.documentElement
    const had = root.classList.contains('dark')
    root.classList.toggle('dark', theme === 'dark')
    const metas = [['robots', 'noindex, nofollow'], ['referrer', 'no-referrer']].map(([name, content]) => {
      const m = document.createElement('meta')
      m.name = name
      m.content = content
      document.head.appendChild(m)
      return m
    })
    const prevTitle = document.title
    document.title = demo ? 'DEMO · Live' : 'Live'
    return () => {
      root.classList.toggle('dark', had)
      metas.forEach((m) => m.remove())
      document.title = prevTitle
    }
  }, [theme, demo])

  useEffect(() => {
    const onResize = () => setAutoCompact(window.innerWidth < window.innerHeight)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Zegar („ile temu”, odliczanie): co sekundę.
  useEffect(() => {
    const id = window.setInterval(() => setTick(Date.now()), 1000)
    return () => window.clearInterval(id)
  }, [])

  // Pełny ekran: klawisz F albo dwuklik; kursor znika po 3 s bezruchu.
  useEffect(() => {
    const toggle = () => {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined)
      else void document.documentElement.requestFullscreen?.().catch(() => undefined)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'f' || e.key === 'F') toggle() }
    let timer = window.setTimeout(() => setIdle(true), 3000)
    const onMove = () => {
      setIdle(false)
      window.clearTimeout(timer)
      timer = window.setTimeout(() => setIdle(true), 3000)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('dblclick', toggle)
    window.addEventListener('mousemove', onMove)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('dblclick', toggle)
      window.removeEventListener('mousemove', onMove)
      window.clearTimeout(timer)
    }
  }, [])

  const accept = (d: LivePayload) => {
    const ids = new Set(d.stats.events.map((e) => e.id))
    // Animacja tylko dla zdarzeń, których nie było w poprzedniej odpowiedzi (nie przy pierwszym wczytaniu).
    if (seen.current) {
      const added = new Set([...ids].filter((id) => !seen.current!.has(id)))
      if (added.size) setFresh(added)
    }
    seen.current = ids
    const st = new Date(d.serverTime).getTime()
    if (Number.isFinite(st)) setOffset(st - Date.now())
    setData(d)
    setStatus('ok')
  }

  // DEMO: wszystko w przeglądarce, żadnych zapytań do API.
  useEffect(() => {
    if (!demo) return
    const scene = (['before', 'full'].includes(qs.get('scene') ?? '') ? qs.get('scene') : 'mid') as DemoScene
    const st: DemoState = demoInit(slug || 'demo', scene, qs.get('privacy'))
    accept(demoPayload(st))
    const id = window.setInterval(() => {
      demoTick(st)
      accept(demoPayload(st))
    }, 1000)
    return () => window.clearInterval(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demo, slug])

  // Na żywo: odpytywanie co ok. 5 s; błąd sieci = zostaje ostatni stan + kropka „brak połączenia”; samo wraca.
  useEffect(() => {
    if (demo) return
    if (!isLiveKeyFormat(key) || !slug) {
      setStatus('gone')
      return
    }
    let stopped = false
    let timer = 0
    let running = false
    let fails = 0
    const schedule = (ms: number) => {
      window.clearTimeout(timer)
      if (!stopped) timer = window.setTimeout(() => void run(), ms)
    }
    const run = async () => {
      if (stopped || running) return
      running = true
      const r = await fetchLiveScreen(slug, key)
      running = false
      if (stopped) return
      if (r.kind === 'ok') {
        fails = 0
        accept(r.data)
        schedule(Math.min(10_000, Math.max(4000, Number(r.data.pollMs) || 5000)))
      } else if (r.kind === 'gone') {
        // Klucz zmieniony albo ekran wyłączony: nic nie pokazujemy; sprawdzamy rzadko, czy wrócił.
        setData(null)
        seen.current = null
        setStatus('gone')
        schedule(30_000)
      } else {
        fails += 1
        setStatus((s) => (s === 'loading' && fails < 2 ? 'loading' : 'offline'))
        schedule(Math.min(15_000, 3000 + fails * 2000))
      }
    }
    refetch.current = () => schedule(0)
    const onVisible = () => { if (document.visibilityState === 'visible') schedule(0) }
    const onOnline = () => schedule(0)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onOnline)
    void run()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onOnline)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [demo, slug, key])

  useEffect(() => {
    if (!fresh.size) return
    const id = window.setTimeout(() => setFresh(new Set()), 1500)
    return () => window.clearTimeout(id)
  }, [fresh])

  const now = tick + offset
  const opensMs = data?.opensAt ? new Date(data.opensAt).getTime() : NaN
  const before = data?.phase === 'before'
  // Licznik doszedł do zera, a serwer jeszcze mówi „before” → dopytaj od razu (raz na sekundę, aż się przełączy).
  const due = before && Number.isFinite(opensMs) && opensMs <= now
  useEffect(() => {
    if (due && !demo) refetch.current()
  }, [due, demo, tick])

  const taken = useCountUp(data?.stats.taken ?? 0)
  const [bump, setBump] = useState(false)
  const lastTaken = useRef<number | null>(null)
  useEffect(() => {
    const v = data?.stats.taken
    if (v === undefined) return
    if (lastTaken.current !== null && v > lastTaken.current) {
      setBump(true)
      const id = window.setTimeout(() => setBump(false), 750)
      lastTaken.current = v
      return () => window.clearTimeout(id)
    }
    lastTaken.current = v
  }, [data?.stats.taken])

  const rootClass = `lv-root ${compact ? 'lv-compact' : 'lv-full'}${idle ? ' lv-idle' : ''}${demo ? ' lv-isdemo' : ''}`
  const demoMarks = demo && (
    <>
      <div className="lv-demo" aria-hidden="true"><i>DEMO</i></div>
      <div className="lv-demo-tag">DEMO</div>
      <div className="lv-demo-bar">{t.demoNote}</div>
    </>
  )

  if (!data) {
    return (
      <div className={rootClass}>
        <style>{CSS}</style>
        <div className="lv-stage">
          <div className="lv-msg">
            {status === 'gone' ? (
              <><b>{t.unavailable}</b><span>{t.unavailableHint}</span></>
            ) : (
              <><b>{t.loading}</b>{status === 'offline' && <span>{t.offline}</span>}</>
            )}
          </div>
          {demoMarks}
        </div>
      </div>
    )
  }

  const s = data.stats
  const cap = s.capacity
  const pct = cap ? Math.min(100, Math.max(0, (s.taken / cap) * 100)) : 0
  const title = (lang === 'pl' ? data.title.pl ?? data.title.en : data.title.en ?? data.title.pl) ?? data.title.it ?? ''
  const closed = data.phase === 'closed'
  // Twardy limit miejsc: po komplecie „Full — waiting list open” + SAMA liczba oczekujących (bez nazwisk).
  // Limit miękki: napisy jak dotąd („Limit reached · Sign-ups are still open”).
  const hardWaitlist = liveCapacityNote(s, data.phase) === 'hard_waitlist'
  const stateLine = s.full
    ? (closed ? t.fullClosed : hardWaitlist ? ((s.waitlist ?? 0) > 0 ? t.waitingN(s.waitlist ?? 0) : '') : t.stillOpen)
    : closed ? t.closed : ''
  const maxRows = compact ? 5 : 7 // ile się faktycznie zmieści, rozstrzyga CSS (zawijanie listy)
  const events = s.events.slice(0, maxRows)
  const shortUrl = data.registerUrl.replace(/^https?:\/\//, '')
  // Adres łamie się tylko po ukośnikach (nie w środku słowa).
  const urlNode = shortUrl.split('/').map((part, i) => (i === 0 ? <span key={i}>{part}</span> : <span key={i}><wbr />/{part}</span>))
  const listOff = data.privacy === 'off'
  const opensLabel = Number.isFinite(opensMs)
    ? new Date(opensMs).toLocaleString(lang === 'pl' ? 'pl-PL' : 'en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Warsaw' }) + ' (PL)'
    : ''

  const footer = (
    <div className="lv-foot">
      <Qr url={data.registerUrl} />
      <div className="lv-url"><small>{t.register}</small><div>{urlNode}</div></div>
    </div>
  )

  return (
    <div className={rootClass}>
      <style>{CSS}</style>
      <div className="lv-stage">
        <div className="lv-head">
          <div className="lv-title">{title}</div>
          <div className="lv-conn" title={status === 'offline' ? t.offline : t.live}>
            <span className={`lv-dot${status === 'offline' || demo ? ' lv-off' : ''}`} />
            {demo ? 'demo' : status === 'offline' ? t.offline : t.live}
          </div>
        </div>

        <div className="lv-main">
          <div className="lv-left">
            <div className="lv-label">{cap ? t.taken : t.registered}</div>
            <div className="lv-count">
              <b className={bump ? 'lv-bump' : ''}>{taken}</b>
              {cap ? <span>/ {cap}</span> : null}
            </div>
            {cap ? (
              <>
                <div className="lv-bar" role="progressbar" aria-valuemin={0} aria-valuemax={cap} aria-valuenow={Math.min(s.taken, cap)}>
                  <div className={`lv-fill${s.full ? ' lv-fullbar' : ''}`} style={{ width: `${pct}%` }} />
                </div>
                <div className="lv-leftrow">
                  {s.full ? <div className="lv-limit" data-capacity-note={hardWaitlist ? 'hard_waitlist' : closed ? 'full_closed' : 'soft_open'}>{closed ? t.fullClosed : hardWaitlist ? t.fullWaitlist : t.limit}</div> : <div className="lv-leftn">{t.leftN(s.left ?? 0)}</div>}
                  {stateLine && !(s.full && closed) && <div className="lv-state">{stateLine}</div>}
                </div>
              </>
            ) : (
              stateLine && <div className="lv-leftrow"><div className="lv-state">{stateLine}</div></div>
            )}
            <div className="lv-stats">
              <span>{t.paid}:<b>{s.paidRegistrations}</b></span>
              <span>{t.registrations}:<b>{s.registrations}</b></span>
              <span>{t.countries}:<b>{s.countries}</b></span>
            </div>
            {s.recentRegistrations > 0 && !before && <div className="lv-recent">{t.recent(s.recentRegistrations)}</div>}
            {!compact && data.rooms.length > 0 && (
              <div className="lv-rooms">
                {data.rooms.slice(0, 6).map((r) => (
                  <div key={r.id} className={`lv-room${r.soldOut ? ' lv-sold' : ''}`}>
                    <span>{roomLabel(r.name, lang)}</span>
                    <b>{r.soldOut ? t.soldOut : t.roomLeft(r.left, r.total)}</b>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lv-right">
            {before && Number.isFinite(opensMs) ? (
              <>
                <Countdown target={opensMs} now={now} lang={lang} opensLabel={opensLabel} />
                {footer}
              </>
            ) : listOff ? (
              <div className="lv-big-qr">
                <Qr url={data.registerUrl} />
                <div className="lv-url"><small>{t.listOff}</small><div>{urlNode}</div></div>
              </div>
            ) : (
              <>
                <div className="lv-label">{t.latest}</div>
                <div className="lv-list">
                  {events.length === 0 ? (
                    <div className="lv-empty">{closed ? t.closed : t.waiting}</div>
                  ) : (
                    events.map((ev) => <Row key={ev.id} ev={ev} lang={lang} now={now} fresh={fresh.has(ev.id)} />)
                  )}
                </div>
                {footer}
              </>
            )}
          </div>
        </div>
        {demoMarks}
      </div>
    </div>
  )
}
