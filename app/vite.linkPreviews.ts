/**
 * Build frontu ▸ „Podgląd linku” wydarzeń (WhatsApp, Messenger, iMessage, Facebook, Telegram, LinkedIn, X).
 *
 * Po `vite build` (hak `closeBundle`) pobiera z publicznego API listę otwartych, nieukrytych eventów
 * (`GET /events`), dla każdego `GET /r/<slug>/config` i zapisuje:
 *   - `dist/r/<slug>/index.html` — kopia zbudowanego `index.html` z podmienionymi znacznikami (`<title>`, opis,
 *     Open Graph, `twitter:card`, `canonical`); skrypty i style bez zmian, ścieżki bezwzględne;
 *   - `dist/link-previews.json` — lista wygenerowanych podglądów (dane publiczne; zapas na kolejny build),
 *   - `dist/sitemap.xml` — strona główna + publiczne eventy.
 * Hosting statyczny (Render Static Site) serwuje istniejący plik PRZED regułą SPA `/* → /index.html`, więc robot
 * komunikatora dostaje znaczniki eventu, a człowiek tę samą aplikację.
 *
 * Build NIGDY nie pada z powodu tego kroku: API śpi / nie odpowiada / zwraca błąd → ostrzeżenie w logu i (jeśli się da)
 * podglądy z ostatniego wdrożenia (`<adres frontu>/link-previews.json`); w najgorszym razie build bez plików per event
 * (wszędzie podgląd ogólny z `index.html`).
 *
 * Zmienne środowiskowe buildu (wszystkie opcjonalne):
 *   VITE_API_URL / LINK_PREVIEW_API_URL — adres API (domyślnie https://icpe-api.onrender.com),
 *   LINK_PREVIEW_SITE_URL — adres frontu (domyślnie https://rejestracja.icpemission.pl),
 *   LINK_PREVIEWS=off — wyłącza krok.
 * Bez zależności npm: `fetch` i `node:fs` (Node 18+).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import {
  applyLinkPreview, buildLinkPreview, imageInfo, isPreviewSlug, linkPreviewImageCandidates, linkPreviewSitemap,
  linkPreviewSkipReason, LINK_PREVIEW_DEFAULT_IMAGE, LINK_PREVIEW_IMAGE_SPEC, LINK_PREVIEW_LANGS, LINK_PREVIEW_SITE_URL,
  type LinkPreview, type LinkPreviewEvent, type LinkPreviewImage,
} from '../shared/src/linkPreview.ts'

export const LINK_PREVIEW_DEFAULT_API = 'https://icpe-api.onrender.com'
const MAX_EVENTS = 200
const MAX_IMAGE_BYTES = 8_000_000

type FetchLike = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<{
  ok: boolean; status: number; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer>
}>

export interface LinkPreviewBuildOptions {
  /** katalog z gotowym buildem (z `index.html`) */
  distDir: string
  apiUrl?: string
  siteUrl?: string
  fetchImpl?: FetchLike
  log?: (line: string) => void
  /** ile razy pytać API o listę eventów (darmowy plan Render usypia API — pierwsza odpowiedź trwa do ok. minuty) */
  attempts?: number
  timeoutMs?: number
  retryDelayMs?: number
  /** adres listy z ostatniego wdrożenia; `''` wyłącza zapas */
  lastKnownUrl?: string
}

export interface LinkPreviewBuildResult {
  source: 'api' | 'last-known' | 'none'
  written: string[]
  skipped: Array<{ slug: string; reason: string }>
  warnings: string[]
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function withTimeout<T>(ms: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ctl = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const gate = new Promise<never>((_, reject) => {
    timer = setTimeout(() => { ctl.abort(); reject(new Error(`brak odpowiedzi w ${Math.round(ms / 1000)} s`)) }, ms)
  })
  try {
    return await Promise.race([run(ctl.signal), gate])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200)

/** Generuje pliki podglądu w gotowym buildzie. Nie rzuca wyjątków — problemy trafiają do `warnings`. */
export async function generateLinkPreviews(opts: LinkPreviewBuildOptions): Promise<LinkPreviewBuildResult> {
  const result: LinkPreviewBuildResult = { source: 'none', written: [], skipped: [], warnings: [] }
  const log = opts.log ?? ((l: string) => console.log(l))
  const warn = (m: string) => { result.warnings.push(m); log(`[podgląd linku] OSTRZEŻENIE: ${m}`) }
  try {
    const distDir = resolve(opts.distDir)
    const apiUrl = (opts.apiUrl || LINK_PREVIEW_DEFAULT_API).replace(/\/+$/, '')
    const siteUrl = (opts.siteUrl || LINK_PREVIEW_SITE_URL).replace(/\/+$/, '')
    const doFetch = opts.fetchImpl ?? ((globalThis as { fetch?: FetchLike }).fetch as FetchLike | undefined)
    const timeoutMs = opts.timeoutMs ?? 30_000
    const attempts = Math.max(1, opts.attempts ?? 1)
    const retryDelayMs = opts.retryDelayMs ?? 5_000
    const indexPath = join(distDir, 'index.html')
    if (!existsSync(indexPath)) { warn(`brak ${indexPath} — pomijam (build bez podglądów per event).`); return result }
    const indexHtml = readFileSync(indexPath, 'utf8')
    if (!doFetch) { warn('brak globalnego fetch (Node < 18) — pomijam.'); return result }

    const getJson = (url: string, ms = timeoutMs) => withTimeout(ms, async (signal) => {
      const res = await doFetch(url, { signal, headers: { Accept: 'application/json' } })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
    })

    // ── obraz: pierwszy kandydat, który naprawdę istnieje ───────────────────────────────────────────────
    const localFile = (src: string): string | null => {
      let rel: string
      try { rel = decodeURIComponent(src.split(/[?#]/)[0]) } catch { return null }
      const p = resolve(distDir, `.${rel}`)
      return p.startsWith(distDir + sep) && existsSync(p) ? p : null
    }
    const checkImage = async (c: LinkPreviewImage, slug: string): Promise<LinkPreviewImage | null> => {
      let bytes: Uint8Array
      const local = c.src.startsWith('/') ? c.src : c.src.startsWith(`${siteUrl}/`) ? c.src.slice(siteUrl.length) : null
      if (local !== null) {
        const p = localFile(local)
        if (!p) return null
        bytes = readFileSync(p)
      } else {
        try {
          bytes = await withTimeout(Math.min(timeoutMs, 15_000), async (signal) => {
            const res = await doFetch(c.src, { signal })
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            return new Uint8Array(await res.arrayBuffer())
          })
        } catch (e) {
          warn(`${slug}: obraz ${c.src} nie odpowiada (${errText(e)}) — biorę następny.`)
          return null
        }
      }
      const info = imageInfo(bytes)
      if (!info || bytes.length > MAX_IMAGE_BYTES) {
        warn(`${slug}: ${c.src} nie jest obrazem JPEG / PNG / WebP / GIF albo jest za duży — biorę następny.`)
        return null
      }
      if (c.src !== LINK_PREVIEW_DEFAULT_IMAGE) {
        const notes: string[] = []
        if (info.w !== LINK_PREVIEW_IMAGE_SPEC.w || info.h !== LINK_PREVIEW_IMAGE_SPEC.h) notes.push(`wymiary ${info.w} × ${info.h} (zalecane ${LINK_PREVIEW_IMAGE_SPEC.w} × ${LINK_PREVIEW_IMAGE_SPEC.h})`)
        if (bytes.length > LINK_PREVIEW_IMAGE_SPEC.maxBytes) notes.push(`rozmiar ${Math.round(bytes.length / 1024)} kB (zalecane do ${Math.round(LINK_PREVIEW_IMAGE_SPEC.maxBytes / 1024)} kB)`)
        if (info.type === 'image/webp' || info.type === 'image/gif') notes.push(`format ${info.type} (część komunikatorów wymaga JPEG / PNG)`)
        if (notes.length) log(`[podgląd linku] uwaga: ${slug}: obraz ${c.src} — ${notes.join('; ')}.`)
      }
      return { ...c, w: info.w, h: info.h, type: info.type }
    }
    const pickImage = async (ev: LinkPreviewEvent): Promise<LinkPreviewImage | null> => {
      for (const c of linkPreviewImageCandidates(ev)) {
        const ok = await checkImage(c, ev.slug)
        if (ok) return ok
      }
      return null
    }

    // ── zapas: podglądy z ostatniego wdrożenia ──────────────────────────────────────────────────────────
    let lastKnown: Map<string, LinkPreview> | null | undefined
    const lastKnownUrl = opts.lastKnownUrl ?? `${siteUrl}/link-previews.json`
    const loadLastKnown = async (): Promise<Map<string, LinkPreview> | null> => {
      if (lastKnown !== undefined) return lastKnown
      lastKnown = null
      if (!lastKnownUrl) return null
      try {
        const doc = (await getJson(lastKnownUrl, Math.min(timeoutMs, 15_000))) as { previews?: unknown }
        const map = new Map<string, LinkPreview>()
        for (const raw of Array.isArray(doc?.previews) ? doc.previews.slice(0, MAX_EVENTS) : []) {
          const p = sanitizeStored(raw, siteUrl)
          if (p && p.slug) map.set(p.slug, p)
        }
        lastKnown = map
      } catch (e) {
        warn(`lista z ostatniego wdrożenia (${lastKnownUrl}) niedostępna — ${errText(e)}.`)
      }
      return lastKnown
    }
    const fromLastKnown = async (slug: string): Promise<LinkPreview | null> => {
      const p = (await loadLastKnown())?.get(slug) ?? null
      if (!p) return null
      // obraz z poprzedniego wdrożenia mógł zniknąć z plików strony → wtedy obraz domyślny
      const im = p.image ? await checkImage({ src: p.image, alt: p.imageAlt }, slug) : null
      const image = im ?? (await checkImage({ src: LINK_PREVIEW_DEFAULT_IMAGE }, slug))
      const out: LinkPreview = { ...p }
      delete out.imageWidth; delete out.imageHeight; delete out.imageType
      if (!image) { out.image = ''; delete out.imageAlt; return out }
      return { ...out, image: image.src.startsWith('/') ? `${siteUrl}${image.src}` : image.src, imageWidth: image.w, imageHeight: image.h, imageType: image.type, imageAlt: p.imageAlt || p.title }
    }

    const previews: LinkPreview[] = []
    const write = (p: LinkPreview): boolean => {
      if (!p.slug || !isPreviewSlug(p.slug)) return false
      const html = applyLinkPreview(indexHtml, p)
      if (html === null) { warn(`${p.slug}: index.html bez <head> — pomijam.`); return false }
      const dir = join(distDir, 'r', p.slug)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, 'index.html'), html, 'utf8')
      previews.push(p)
      result.written.push(p.slug)
      return true
    }

    // ── lista eventów z API (z ponowieniami — darmowe API potrzebuje czasu na obudzenie) ─────────────────
    let list: unknown[] | null = null
    for (let i = 1; i <= attempts && list === null; i++) {
      try {
        const data = await getJson(`${apiUrl}/events`)
        if (!Array.isArray(data)) throw new Error('odpowiedź nie jest listą')
        list = data
      } catch (e) {
        warn(`lista eventów z ${apiUrl}/events — próba ${i} z ${attempts}: ${errText(e)}.`)
        if (i < attempts) await sleep(retryDelayMs)
      }
    }

    if (list === null) {
      const known = await loadLastKnown()
      if (known && known.size) {
        for (const slug of known.keys()) {
          const p = await fromLastKnown(slug)
          if (p) write(p)
        }
        result.source = 'last-known'
        warn(`API nie odpowiada — użyto podglądów z ostatniego wdrożenia (${result.written.length}). Nowe eventy i zmiany pojawią się po kolejnym buildzie.`)
      } else {
        warn('API nie odpowiada i nie ma listy z ostatniego wdrożenia — build BEZ podglądów per event (wszystkie linki pokażą podgląd ogólny). Uruchom build ponownie, gdy API działa.')
      }
    } else {
      result.source = 'api'
      const slugs: string[] = []
      for (const row of list.slice(0, MAX_EVENTS)) {
        const slug = (row as { slug?: unknown } | null)?.slug
        if (typeof slug !== 'string' || !slug) continue
        if (!isPreviewSlug(slug)) { result.skipped.push({ slug: String(slug).slice(0, 80), reason: 'adres (slug) ze znakami spoza a–z, 0–9, „-”, „_”' }); continue }
        if (!slugs.includes(slug)) slugs.push(slug)
      }
      if (list.length > MAX_EVENTS) warn(`lista ma ${list.length} eventów — podglądy tylko dla pierwszych ${MAX_EVENTS}.`)
      for (const slug of slugs) {
        try {
          const cfg = (await getJson(`${apiUrl}/r/${encodeURIComponent(slug)}/config?locale=pl`)) as Record<string, unknown> | null
          if (!cfg || typeof cfg !== 'object') throw new Error('pusta odpowiedź')
          const ev = { ...cfg, slug } as LinkPreviewEvent
          const reason = linkPreviewSkipReason(ev)
          if (reason) { result.skipped.push({ slug, reason }); continue }
          const p = buildLinkPreview(ev, { siteUrl, image: await pickImage(ev) })
          if (!p.title) { result.skipped.push({ slug, reason: 'brak tytułu' }); continue }
          write(p)
        } catch (e) {
          const p = await fromLastKnown(slug).catch(() => null)
          if (p && write(p)) warn(`${slug}: dane eventu niedostępne (${errText(e)}) — użyto podglądu z ostatniego wdrożenia.`)
          else { warn(`${slug}: dane eventu niedostępne (${errText(e)}) — bez własnego podglądu.`); result.skipped.push({ slug, reason: 'dane niedostępne' }) }
        }
      }
      if (!slugs.length) log('[podgląd linku] API nie zwróciło żadnego publicznego, otwartego eventu — brak plików per event.')
    }

    writeFileSync(join(distDir, 'link-previews.json'), `${JSON.stringify({ kind: 'icpe-link-previews', generatedAt: new Date().toISOString(), source: result.source, previews }, null, 1)}\n`, 'utf8')
    writeFileSync(join(distDir, 'sitemap.xml'), linkPreviewSitemap(result.written, siteUrl), 'utf8')
    for (const p of previews) log(`[podgląd linku] /r/${p.slug} → „${p.title}” [${p.lang}] · obraz ${p.image || '—'}${p.imageWidth ? ` (${p.imageWidth} × ${p.imageHeight})` : ''}`)
    for (const s of result.skipped) log(`[podgląd linku] /r/${s.slug} — bez własnego podglądu (${s.reason})`)
    log(`[podgląd linku] gotowe: ${result.written.length} plik(ów), źródło: ${result.source === 'api' ? 'API' : result.source === 'last-known' ? 'ostatnie wdrożenie' : 'brak'}, ostrzeżeń: ${result.warnings.length}.`)
  } catch (e) {
    warn(`nieoczekiwany błąd — ${errText(e)}. Build idzie dalej bez (reszty) podglądów.`)
  }
  return result
}

/** Wpis z `link-previews.json` poprzedniego wdrożenia: tylko znane pola, adresy wyłącznie tego frontu / https. */
function sanitizeStored(raw: unknown, siteUrl: string): LinkPreview | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max) : '')
  const slug = str(r.slug, 100)
  const title = str(r.title, 200)
  if (!isPreviewSlug(slug) || !title) return null
  const isLang = (v: unknown): v is LinkPreview['lang'] => typeof v === 'string' && (LINK_PREVIEW_LANGS as readonly string[]).includes(v)
  const image = str(r.image, 600)
  return {
    slug,
    lang: isLang(r.lang) ? r.lang : 'pl',
    altLangs: Array.isArray(r.altLangs) ? r.altLangs.filter(isLang) : [],
    title,
    description: str(r.description, 300),
    url: `${siteUrl}/r/${encodeURIComponent(slug)}`,
    image: /^https:\/\/[^\s"'<>]+$/i.test(image) ? image : '',
    imageAlt: str(r.imageAlt, 200) || undefined,
  }
}

/** Wtyczka Vite: uruchamia generowanie po zapisaniu plików buildu. Błąd tego kroku nie przerywa buildu. */
export function linkPreviewsPlugin() {
  let outDir = ''
  let failed = false
  return {
    name: 'icpe-link-previews',
    apply: 'build' as const,
    configResolved(config: { root: string; build: { outDir: string } }) {
      outDir = resolve(config.root, config.build.outDir)
    },
    buildEnd(error?: Error) {
      if (error) failed = true
    },
    async closeBundle() {
      const env = process.env
      if (failed || !outDir) return
      if ((env.LINK_PREVIEWS || '').toLowerCase() === 'off') { console.log('[podgląd linku] wyłączone (LINK_PREVIEWS=off).'); return }
      // Build na Render: `RENDER` albo `RENDER_GIT_COMMIT` (z tej drugiej korzysta już znacznik wersji w vite.config.ts).
      const onRender = !!(env.RENDER || env.RENDER_GIT_COMMIT)
      await generateLinkPreviews({
        distDir: outDir,
        apiUrl: env.LINK_PREVIEW_API_URL || env.VITE_API_URL || LINK_PREVIEW_DEFAULT_API,
        siteUrl: env.LINK_PREVIEW_SITE_URL || LINK_PREVIEW_SITE_URL,
        // Na Render: do 4 prób po 30 s (budzenie darmowego API); lokalnie jedna krótka próba.
        attempts: onRender ? 4 : 1,
        timeoutMs: onRender ? 30_000 : 8_000,
        retryDelayMs: 5_000,
        ...(onRender ? {} : { lastKnownUrl: env.LINK_PREVIEW_LAST_KNOWN_URL ?? '' }),
      })
    },
  }
}
