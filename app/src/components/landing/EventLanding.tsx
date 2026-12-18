import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { Calendar, ChevronLeft, ChevronRight, Mail, MapPin, X } from 'lucide-react'
import {
  computePrice, formatMoney, groupGuests, guestGroupI18nKey, landingCta, landingPriceTable, landingSchedule, pickHeadingText,
  pickLandingText, planLabel, priceLevels, pricingAt, pricingFor, roomLabel, LINK_PREVIEW_ATTR,
} from '@icpe/shared'
import type {
  EventInstanceDto, LandingConfig, LandingCta, LandingEngine, LandingImage, LandingList, LandingPriceTable, LandingSection, LText, PricingConfig,
} from '@icpe/shared'
import { eventGuests, eventLocation, pickLang, type EventConfig } from '../../lib/api'
import { bcp47, formatDateRange } from '../../lib/utils'
import { track } from '../../lib/analytics'
import RegistrationCountdown from '../funnel/RegistrationCountdown'
import './landing.css'

const ENGINE: LandingEngine = { computePrice, pricingAt, pricingFor, priceLevels }
const SIGNUP_ID = 'lp-zapisy'

export interface EventLandingProps {
  event: EventInstanceDto
  eventConfig: EventConfig | null
  landing: LandingConfig
  /** Surowy cennik eventu (bazowy + cenniki walut). */
  rawPricing: PricingConfig
  /** Waluta gościa wg istniejącej reguły (kraj → waluta; przed podaniem kraju — język). */
  currency: string
  /** Event ma cenniki w kilku walutach → dopisek, że waluta zależy od kraju zamieszkania. */
  multiCurrency: boolean
  /** Przejście do formularza zapisu (`section` = nazwa sekcji, z której kliknięto). */
  onRegister: (section: string) => void
  /** Odliczanie doszło do zera — rodzic przelicza stan zapisów. */
  onOpened?: () => void
  /** Napis podglądu z panelu (landing wyłączony / wersja robocza). */
  previewNote?: string
}

function isoDay(d: string, lng: string): string {
  const [y, m, day] = d.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, day, 12)).toLocaleDateString(bcp47(lng), { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

/** Akapity z tekstu (pusta linia = nowy akapit). */
function Paragraphs({ text }: { text: string }) {
  const parts = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
  if (!parts.length) return null
  return (
    <div className="lp-body">
      {parts.map((p, i) => <p key={i}>{p}</p>)}
    </div>
  )
}

function Photo({ image, lng, eager, className }: { image: LandingImage; lng: string; eager?: boolean; className?: string }) {
  const alt = pickLandingText(image.alt, lng) || pickLandingText(image.caption, lng)
  return (
    <img
      src={image.src}
      alt={alt}
      className={className}
      width={image.w}
      height={image.h}
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      style={image.pos ? { objectPosition: image.pos } : undefined}
      {...(eager ? { fetchpriority: 'high' } : {})}
    />
  )
}

function Lists({ lists, lng }: { lists?: LandingList[]; lng: string }) {
  const shown = (lists ?? []).filter((l) => l.items.length > 0)
  if (!shown.length) return null
  return (
    <div className={`lp-cards${shown.length === 1 ? ' lp-cards--one' : ''}`}>
      {shown.map((l, i) => {
        const title = pickLandingText(l.title, lng)
        return (
          <div key={i} className="lp-card">
            {title && <h3 className="lp-h3">{title}</h3>}
            <ul className="lp-list">
              {l.items.map((it, j) => <li key={j}>{pickLandingText(it, lng)}</li>)}
            </ul>
          </div>
        )
      })}
    </div>
  )
}

function Head({ s, lng, id }: { s: LandingSection; lng: string; id: string }) {
  const kicker = pickLandingText(s.kicker, lng)
  const title = pickLandingText(s.title, lng)
  const lead = pickLandingText(s.lead, lng)
  if (!kicker && !title && !lead) return null
  return (
    <div className="lp-head">
      {kicker && <p className="lp-kicker">{kicker}</p>}
      {title && <h2 className="lp-h2" id={id}>{title}</h2>}
      {lead && <p className="lp-lead">{lead}</p>}
    </div>
  )
}

/**
 * JEDYNE miejsce, które rysuje przycisk zapisu wg celu z `landingCta` (shared/src/landing.ts):
 *  - `register`  → formularz rejestracji,
 *  - `countdown` → przewinięcie do odliczania i listy zainteresowanych,
 *  - `waitlist`  → twardy limit miejsc i komplet: formularz zapisu na listę oczekujących (ten sam adres `#rejestracja`),
 *  - `closed`    → sama informacja.
 */
function CtaButton({ cta, section, onRegister, label, small, ghost }: {
  cta: LandingCta
  section: string
  onRegister: (section: string) => void
  label?: string
  small?: boolean
  ghost?: boolean
}) {
  const { t } = useTranslation()
  const cls = `lp-btn${small ? ' lp-btn--sm' : ''}${ghost ? ' lp-btn--ghost' : ''}`
  if (cta.kind === 'closed') return <span className="lp-pill">{t('landing.badge_closed')}</span>
  if (cta.kind === 'countdown') {
    return (
      <button
        type="button"
        className={cls}
        onClick={() => {
          track('landing_cta_clicked', { section, target: 'waitlist' })
          const el = document.getElementById(SIGNUP_ID)
          el?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'start' })
          el?.querySelector<HTMLInputElement>('input[type="email"]')?.focus({ preventScroll: true })
        }}
      >
        {small ? t('lp.notify_short') : t('waitlist.title')}
      </button>
    )
  }
  if (cta.kind === 'waitlist') {
    // Własna etykieta przycisku z konfiguracji landingu mówi „Zarejestruj się” — przy komplecie zawsze tekst systemowy.
    return (
      <button type="button" className={cls} data-cta="waitlist" onClick={() => onRegister(section)}>
        {small ? t('spotwl.cta_short') : t('spotwl.cta')}
      </button>
    )
  }
  return (
    <button type="button" className={cls} onClick={() => onRegister(section)}>
      {label || t('landing.cta')}
    </button>
  )
}

function Lightbox({ images, index, lng, onClose, onGo }: { images: LandingImage[]; index: number; lng: string; onClose: () => void; onGo: (i: number) => void }) {
  const { t } = useTranslation()
  const closeRef = useRef<HTMLButtonElement>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const n = images.length
  const go = useCallback((d: number) => onGo((index + d + n) % n), [index, n, onGo])
  useEffect(() => {
    closeRef.current?.focus()
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = prevOverflow }
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose() }
      else if (e.key === 'ArrowRight') go(1)
      else if (e.key === 'ArrowLeft') go(-1)
      else if (e.key === 'Tab') {
        // fokus zostaje w oknie zdjęcia
        const f = boxRef.current?.querySelectorAll<HTMLElement>('button')
        if (!f || !f.length) return
        const first = f[0]
        const last = f[f.length - 1]
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, onClose])
  const im = images[index]
  const caption = pickLandingText(im.caption, lng)
  return (
    <div className="lp-lightbox" role="dialog" aria-modal="true" aria-label={caption || t('lp.photo')} ref={boxRef} onClick={onClose}>
      <button ref={closeRef} type="button" className="lp-lightbox__btn lp-lightbox__close" aria-label={t('lp.close')} onClick={onClose}><X size={22} /></button>
      {n > 1 && (
        <button type="button" className="lp-lightbox__btn lp-lightbox__prev" aria-label={t('lp.photo_prev')} onClick={(e) => { e.stopPropagation(); go(-1) }}><ChevronLeft size={24} /></button>
      )}
      <img
        className="lp-lightbox__img"
        src={im.src}
        alt={pickLandingText(im.alt, lng) || caption}
        width={im.w}
        height={im.h}
        onClick={(e) => e.stopPropagation()}
      />
      {n > 1 && (
        <button type="button" className="lp-lightbox__btn lp-lightbox__next" aria-label={t('lp.photo_next')} onClick={(e) => { e.stopPropagation(); go(1) }}><ChevronRight size={24} /></button>
      )}
      <p className="lp-lightbox__cap" aria-live="polite">{caption}</p>
      {n > 1 && <p className="lp-lightbox__count">{index + 1} / {n}</p>}
    </div>
  )
}

function Gallery({ images, lng }: { images: LandingImage[]; lng: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState<number | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  if (!images.length) return null
  return (
    <>
      <div className="lp-gallery">
        {images.map((im, i) => {
          const caption = pickLandingText(im.caption, lng)
          return (
            <button
              key={`${im.src}-${i}`}
              type="button"
              className="lp-shot"
              aria-label={`${t('lp.photo_open')}${caption ? `: ${caption}` : ` ${i + 1}`}`}
              onClick={(e) => { opener.current = e.currentTarget; setOpen(i) }}
            >
              <Photo image={im} lng={lng} />
              {caption && <span className="lp-shot__cap" aria-hidden="true">{caption}</span>}
            </button>
          )
        })}
      </div>
      {open !== null && (
        <Lightbox
          images={images}
          index={open}
          lng={lng}
          onGo={setOpen}
          onClose={() => { setOpen(null); opener.current?.focus() }}
        />
      )}
    </>
  )
}

// ── Cennik z systemu ─────────────────────────────────────────────────────────

function levelDates(l: { from: string | null; until: string | null }, lng: string, t: (k: string, o?: Record<string, unknown>) => string): string {
  if (l.from && l.until) return t('landing.level_range', { from: isoDay(l.from, lng), until: isoDay(l.until, lng) })
  if (l.until) return t('landing.level_until', { date: isoDay(l.until, lng) })
  if (l.from) return t('landing.level_from', { date: isoDay(l.from, lng) })
  return ''
}

function PricingBlock({ table, lng, availability, multiCurrency, open }: { table: LandingPriceTable; lng: string; availability: Record<string, number>; multiCurrency: boolean; /** zapisy otwarte → wyróżniamy poziom cen obowiązujący dziś */ open: boolean }) {
  const { t } = useTranslation()
  const money = (n: number) => formatMoney(n, table.currency as 'PLN' | 'EUR' | 'USD', lng)
  const levelName = (l: LandingPriceTable['levels'][number]) => pickLang(l.name as string | Record<string, string> | undefined, lng) || t('landing.level_default')
  const single = table.levels.length === 1
  /** Poziom cen obowiązujący dziś — wyróżniany tylko, gdy zapisy są otwarte i poziomów jest kilka. */
  const isNow = (l: LandingPriceTable['levels'][number]): boolean => l.active && !single && open

  type Row = { key: string; name: string; stock: { text: string; out: boolean } | null; cells: Array<{ amount: string; unit: string }> }
  const rows: Row[] = table.rows.map((r) => {
    let stock: Row['stock'] = null
    if (r.stock !== undefined) {
      const left = availability[r.roomId]
      if (typeof left === 'number' && Number.isFinite(left)) {
        stock = left <= 0 ? { text: t('lp.limited_none'), out: true } : { text: t('lp.limited_left', { left: Math.min(left, r.stock), total: r.stock }), out: false }
      } else if (r.stock > 0) {
        stock = { text: t('lp.limited_total', { total: r.stock }), out: false }
      }
    }
    return {
      key: r.roomId,
      name: roomLabel(r.name, lng),
      stock,
      cells: r.prices.map((p, i) => ({
        amount: money(p),
        unit: r.mode === 'person'
          ? t('lp.per_person')
          : r.mode === 'group'
            ? t('lp.for_people', { count: r.people })
            : t('lp.whole_plus', { extra: money(r.extraPerPerson?.[i] ?? 0) }),
      })),
    }
  })
  if (table.noRoomPrices) {
    rows.push({ key: '__noroom', name: table.rows.length ? t('lp.no_room') : t('lp.participation'), stock: null, cells: table.noRoomPrices.map((p) => ({ amount: money(p), unit: t('lp.per_person') })) })
  }

  const childRoom = table.childRoomId ? table.rows.find((r) => r.roomId === table.childRoomId) : null
  const ageLabel = (c: { fromAge: number; ltAge: number }) => (c.ltAge - 1 > c.fromAge ? t('lp.age_range', { from: c.fromAge, to: c.ltAge - 1 }) : t('lp.age_one', { age: c.fromAge }))
  const childRows: Array<{ key: string; label: string; cells: string[] }> = table.children.map((c) => ({
    key: String(c.ltAge),
    label: ageLabel(c),
    cells: c.prices.map((p) => (c.free ? t('lp.free') : money(p))),
  }))
  if (childRows.length && table.adultFromAge !== null) {
    childRows.push({ key: 'adult', label: t('lp.age_from', { age: table.adultFromAge }), cells: table.adultPrices.map((p) => money(p)) })
  }

  const head = (
    <tr>
      <th scope="col">{t('lp.option')}</th>
      {table.levels.map((l) => (
        <th key={l.id} scope="col" className={isNow(l) ? 'lp-is-now' : undefined}>
          {single ? t('lp.price') : levelName(l)}
          {isNow(l) && <span className="lp-now">{t('lp.now')}</span>}
          {!single && <small>{levelDates(l, lng, t)}</small>}
        </th>
      ))}
    </tr>
  )

  return (
    <>
      {/* telefon: karta na każdy typ zakwaterowania */}
      <div className="lp-price-cards">
        {rows.map((r) => (
          <div key={r.key} className="lp-pc">
            <h3 className="lp-pc__name">{r.name}</h3>
            {r.stock && <p className={`lp-pc__stock${r.stock.out ? ' lp-pc__stock--out' : ''}`}>{r.stock.text}</p>}
            <ul className="lp-pc__rows">
              {r.cells.map((c, i) => {
                const l = table.levels[i]
                return (
                  <li key={l.id} className={`lp-pc__row${isNow(l) ? ' lp-is-now' : ''}`}>
                    <span className="lp-pc__lvl">
                      {single ? t('lp.price') : levelName(l)}
                      {isNow(l) && <span className="lp-now">{t('lp.now')}</span>}
                      {!single && <small>{levelDates(l, lng, t)}</small>}
                    </span>
                    <span className="lp-pc__price">
                      <span className="lp-amount">{c.amount}</span>
                      <span className="lp-unit">{c.unit}</span>
                    </span>
                  </li>
                )
              })}
            </ul>
          </div>
        ))}
      </div>
      {/* szeroki ekran: tabela */}
      <div className="lp-price-table-wrap">
        <table className="lp-table">
          <thead>{head}</thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <th scope="row">
                  {r.name}
                  {r.stock && <small className={r.stock.out ? 'lp-pc__stock--out' : undefined}>{r.stock.text}</small>}
                </th>
                {r.cells.map((c, i) => (
                  <td key={table.levels[i].id} className={isNow(table.levels[i]) ? 'lp-is-now' : undefined}>
                    <span className="lp-amount">{c.amount}</span>
                    <span className="lp-unit">{c.unit}</span>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {childRows.length > 0 && (
        <>
          <h3 className="lp-subhead">{t('lp.children')}</h3>
          <div className="lp-table-scroll">
            <table className="lp-table lp-table--compact">
              <thead>
                <tr>
                  <th scope="col">{t('lp.child_age')}</th>
                  {table.levels.map((l) => (
                    <th key={l.id} scope="col" className={isNow(l) ? 'lp-is-now' : undefined}>{single ? t('lp.price') : levelName(l)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {childRows.map((r) => (
                  <tr key={r.key}>
                    <th scope="row">{r.label}</th>
                    {r.cells.map((c, i) => (
                      <td key={table.levels[i].id} className={isNow(table.levels[i]) ? 'lp-is-now' : undefined}><span className="lp-amount">{c}</span></td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="lp-note">
            {childRoom ? t('lp.children_note_room', { room: roomLabel(childRoom.name, lng) }) : t('lp.children_note')}
          </p>
        </>
      )}
      {multiCurrency && <p className="lp-note">{t('landing.currency_note')}</p>}
    </>
  )
}

// ── Strona ───────────────────────────────────────────────────────────────────

export default function EventLanding({ event, eventConfig, landing, rawPricing, currency, multiCurrency, onRegister, onOpened, previewNote }: EventLandingProps) {
  const { t, i18n } = useTranslation()
  const lng = i18n.language
  const sections = useMemo(() => landing.sections.filter((s) => s.visible !== false), [landing])
  const content = eventConfig?.customFields ?? null

  // Stan zapisów → cel przycisku (jedno miejsce: `landingCta`). `tick` wymusza przeliczenie, gdy odliczanie dojdzie do zera.
  const [tick, setTick] = useState(0)
  const cta = useMemo(
    () => landingCta({
      status: event.status, registrationOpensAt: event.registrationOpensAt, capacity: event.capacity, registeredCount: event.registeredCount,
      hardCapacity: event.hardCapacity, spotsReserved: event.spotsReserved,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [event.status, event.registrationOpensAt, event.capacity, event.registeredCount, event.hardCapacity, event.spotsReserved, tick],
  )

  const table = useMemo(() => landingPriceTable(rawPricing, currency, ENGINE), [rawPricing, currency])
  const schedule = useMemo(() => landingSchedule(pricingFor(rawPricing, currency)), [rawPricing, currency])
  const fromPrice = table && !table.free && table.fromPrice !== null ? formatMoney(table.fromPrice, table.currency as 'PLN' | 'EUR' | 'USD', lng) : null

  const hero = sections.find((s) => s.type === 'hero') ?? null
  const eventTitle = pickLang(event.title as string | Record<string, string>, lng)
  const heroTitle = pickLandingText(hero?.title, lng) || eventTitle

  useEffect(() => {
    track('landing_viewed', { sections: sections.length, registration_state: cta.kind })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Tytuł, opis i Open Graph w języku gościa (po stronie przeglądarki). Podgląd linku w komunikatorach
  // czyta HTML bez uruchamiania skryptów — te znaczniki wpisuje build (`app/vite.linkPreviews.ts`,
  // „Pomoc” ▸ „Podgląd linku w WhatsAppie i Messengerze”).
  useEffect(() => {
    const prevTitle = document.title
    const title = pickLandingText(landing.seo?.title, lng) || heroTitle
    const about = sections.find((s) => s.type === 'about')
    const description = (pickLandingText(landing.seo?.description, lng) || pickLandingText(hero?.lead, lng) || pickLandingText(about?.lead, lng) || '').replace(/\s+/g, ' ').slice(0, 300)
    const imgSrc = landing.seo?.image || hero?.image?.src || ''
    let image = ''
    try { image = imgSrc ? new URL(imgSrc, window.location.origin).href : '' } catch { image = '' }
    // adres kanoniczny bez końcowego ukośnika (`/r/<slug>/` i `/r/<slug>` to ta sama strona)
    const url = `${window.location.origin}${window.location.pathname.replace(/\/+$/, '') || '/'}`
    if (title) document.title = title
    // Znaczniki wpisane do HTML przy buildzie (podgląd linku dla robotów komunikatorów, które nie uruchamiają
    // skryptów) zastępujemy wersją w języku gościa — bez duplikatów `og:*` i `canonical`.
    document.head.querySelectorAll(`[${LINK_PREVIEW_ATTR}]`).forEach((el) => el.remove())
    const added: HTMLElement[] = []
    const meta = (attr: 'name' | 'property', key: string, value: string) => {
      if (!value) return
      const m = document.createElement('meta')
      m.setAttribute(attr, key)
      m.content = value
      m.setAttribute('data-lp-meta', '1')
      document.head.appendChild(m)
      added.push(m)
    }
    meta('name', 'description', description)
    meta('property', 'og:type', 'website')
    meta('property', 'og:title', title)
    meta('property', 'og:description', description)
    meta('property', 'og:image', image)
    meta('property', 'og:url', url)
    meta('property', 'og:locale', bcp47(lng).replace('-', '_'))
    meta('name', 'twitter:card', image ? 'summary_large_image' : 'summary')
    const link = document.createElement('link')
    link.rel = 'canonical'
    link.href = url
    link.setAttribute('data-lp-meta', '1')
    document.head.appendChild(link)
    added.push(link)
    return () => {
      added.forEach((el) => el.remove())
      document.title = prevTitle
    }
  }, [landing, lng, heroTitle, hero, sections])

  // Pasek na telefonie: pojawia się, gdy przycisk w nagłówku zniknie z ekranu.
  const heroActions = useRef<HTMLDivElement>(null)
  const [stickyOn, setStickyOn] = useState(false)
  useEffect(() => {
    const el = heroActions.current
    if (!el || typeof IntersectionObserver === 'undefined') { setStickyOn(!el); return }
    const io = new IntersectionObserver(([e]) => setStickyOn(!e.isIntersecting), { threshold: 0 })
    io.observe(el)
    return () => io.disconnect()
  }, [hero?.id])
  const showSticky = cta.kind !== 'closed'

  const guests = eventGuests(content)
    .map((g) => ({ ...g, nameText: pickLang(g.name, lng), bioText: pickLang(g.bio, lng) }))
    .filter((g) => g.nameText)

  const capacity = event.capacity ?? 0
  // Twardy limit: do zajętych doliczamy miejsca zarezerwowane dla zaproszonych z listy oczekujących (limit miękki: 0).
  const taken = (event.registeredCount ?? 0) + (event.hardCapacity ? event.spotsReserved ?? 0 : 0)

  let band = 0
  const render = (s: LandingSection): ReactNode => {
    const headId = `lp-h-${s.id}`
    const titled = !!pickLandingText(s.title, lng)
    const wrap = (children: ReactNode, opts?: { plain?: boolean }) => {
      const alt = opts?.plain ? false : band++ % 2 === 1
      return (
        <section key={s.id} id={`lp-${s.id}`} className={`lp-sec${alt ? ' lp-sec--alt' : ''}`} aria-labelledby={titled ? headId : undefined} data-section={s.type}>
          <div className="lp-wrap">{children}</div>
        </section>
      )
    }
    const body = pickLandingText(s.body, lng)
    const note = pickLandingText(s.note, lng)

    switch (s.type) {
      case 'hero': {
        const kicker = pickLandingText(s.kicker, lng)
        const date = pickLandingText(s.dateText, lng) || formatDateRange(event.startsAt, event.endsAt, lng)
        const place = pickLandingText(s.placeText, lng) || eventLocation(event.location, content, lng)
        const lead = pickLandingText(s.lead, lng)
        return (
          <div key={s.id}>
            <header className="lp-hero" data-section="hero">
              {s.image && <Photo image={s.image} lng={lng} eager className="lp-hero__img" />}
              {s.image && <div className="lp-hero__shade" aria-hidden="true" />}
              <div className="lp-wrap lp-hero__in">
                {kicker && <p className="lp-hero__kicker">{kicker}</p>}
                <h1 className="lp-hero__title">{heroTitle}</h1>
                {(date || place) && (
                  <ul className="lp-hero__meta">
                    {date && <li><Calendar size={18} aria-hidden="true" /><span>{date}</span></li>}
                    {place && <li><MapPin size={18} aria-hidden="true" /><span>{place}</span></li>}
                  </ul>
                )}
                {lead && <p className="lp-hero__lead">{lead}</p>}
                <div className="lp-hero__actions" ref={heroActions}>
                  <CtaButton cta={cta} section="hero" onRegister={onRegister} label={pickLandingText(s.buttonLabel, lng)} />
                  {cta.kind === 'register' && fromPrice && <span className="lp-hero__hint">{t('landing.level_price', { price: fromPrice })}</span>}
                  {cta.kind === 'countdown' && <span className="lp-hero__hint">{t('landing.badge_soon')}</span>}
                </div>
              </div>
            </header>
            {cta.kind === 'countdown' && s.showCountdown !== false && (
              <div className="lp-signup" id={SIGNUP_ID}>
                <div className="lp-wrap">
                  <div className="lp-signup__in">
                    <RegistrationCountdown opensAt={cta.opensAt} instanceId={event.id} onOpen={() => { setTick((n) => n + 1); onOpened?.() }} />
                  </div>
                </div>
              </div>
            )}
            {cta.kind === 'register' && s.showSpots === true && capacity > 0 && (
              <div className="lp-spots">
                <div className="lp-wrap">
                  <div className="lp-spots__in">
                    <div className="lp-spots__row">
                      <strong>{Math.max(0, capacity - taken)} {t('landing.spots_free')}</strong>
                      <span style={{ color: 'var(--muted)' }}>{t('landing.spots_of', { total: capacity })}</span>
                    </div>
                    <div className="lp-spots__bar" aria-hidden="true"><div style={{ width: `${Math.min(100, Math.round((taken / capacity) * 100))}%` }} /></div>
                  </div>
                </div>
              </div>
            )}
          </div>
        )
      }

      case 'about':
      case 'family':
      case 'travel': {
        const address = s.type === 'travel' ? pickLandingText(s.address, lng) : ''
        const text = (
          <div>
            <Head s={s} lng={lng} id={headId} />
            {body && <Paragraphs text={body} />}
            {address && <address className="lp-address">{address}</address>}
            {s.type === 'travel' && s.mapUrl && (
              <div className="lp-actions">
                <a className="lp-btn lp-btn--ghost lp-btn--sm" href={s.mapUrl} target="_blank" rel="noopener noreferrer">
                  <MapPin size={16} aria-hidden="true" /> {t('lp.map_open')}
                </a>
              </div>
            )}
          </div>
        )
        const sideLists = s.type === 'travel' && !s.image && (s.lists ?? []).some((l) => l.items.length > 0)
        return wrap(
          <>
            {s.image ? (
              <div className={`lp-split${s.type === 'family' ? ' lp-split--rev' : ''}`}>
                {text}
                <figure className="lp-figure"><Photo image={s.image} lng={lng} /></figure>
              </div>
            ) : sideLists ? (
              <div className="lp-split lp-split--top">
                {text}
                <div className="lp-side"><Lists lists={s.lists} lng={lng} /></div>
              </div>
            ) : text}
            {s.facts && s.facts.length > 0 && (
              <ul className="lp-facts">
                {s.facts.map((f, i) => (
                  <li key={i} className="lp-fact">
                    <div className="lp-fact__v">{pickLandingText(f.value, lng)}</div>
                    {f.label && <div className="lp-fact__l">{pickLandingText(f.label, lng)}</div>}
                  </li>
                ))}
              </ul>
            )}
            {!sideLists && <Lists lists={s.lists} lng={lng} />}
          </>,
        )
      }

      case 'speakers': {
        // Źródło: goście specjalni eventu (te same dane co na stronie zapisu). Lista zapasowa z treści
        // landingu (`people`) jest używana tylko, gdy event nie ma żadnego gościa.
        const groups = groupGuests(guests)
        const multi = groups.length > 1
        const fallback = guests.length === 0 ? (s.people ?? []) : []
        if (!guests.length && !fallback.length && !note) return null
        return wrap(
          <>
            <Head s={s} lng={lng} id={headId} />
            <div className="lp-people">
              {groups.flatMap((grp) => {
                const key = guestGroupI18nKey(grp)
                const groupTitle = multi ? (key ? t(key) : pickHeadingText(grp.text, lng)) : ''
                return grp.guests.map((g, i) => (
                  <article key={`${grp.key}-${i}`} className="lp-person">
                    {g.photoUrl ? <img className="lp-person__photo" src={g.photoUrl} alt={g.nameText} width={500} height={500} loading="lazy" decoding="async" /> : <div className="lp-person__ph" aria-hidden="true" />}
                    <div className="lp-person__body">
                      {groupTitle && <p className="lp-person__group">{groupTitle}</p>}
                      <h3 className="lp-person__name">{g.nameText}</h3>
                      {g.bioText && <p className="lp-person__bio">{g.bioText}</p>}
                    </div>
                  </article>
                ))
              })}
              {fallback.map((p, i) => {
                const name = pickLandingText(p.name, lng)
                const bio = pickLandingText(p.bio, lng)
                return (
                  <article key={`f-${i}`} className="lp-person">
                    {p.photo ? <img className="lp-person__photo" src={p.photo} alt={name} width={500} height={500} loading="lazy" decoding="async" /> : <div className="lp-person__ph" aria-hidden="true" />}
                    <div className="lp-person__body">
                      <h3 className="lp-person__name">{name}</h3>
                      {bio && <p className="lp-person__bio">{bio}</p>}
                    </div>
                  </article>
                )
              })}
              {note && <div className="lp-person lp-person--more">{note}</div>}
            </div>
          </>,
        )
      }

      case 'venue':
        return wrap(
          <>
            <Head s={s} lng={lng} id={headId} />
            {body && <Paragraphs text={body} />}
            <Gallery images={s.gallery ?? []} lng={lng} />
            <Lists lists={s.lists} lng={lng} />
          </>,
        )

      case 'pricing': {
        if (!table) return null
        return wrap(
          <>
            <Head s={s} lng={lng} id={headId} />
            {table.free ? (
              <p className="lp-lead">{t('lp.free_event')}</p>
            ) : (
              <PricingBlock table={table} lng={lng} availability={eventConfig?.roomAvailability ?? {}} multiCurrency={multiCurrency} open={cta.kind === 'register'} />
            )}
            <Lists lists={s.lists} lng={lng} />
            {note && <p className="lp-note">{note}</p>}
          </>,
        )
      }

      case 'schedule': {
        const roomName = (id: string) => {
          const def = (rawPricing.rooms ?? []).find((r) => String(r.id) === id)
          return def ? roomLabel(def.name, lng) : id
        }
        if (!schedule && !(s.lists ?? []).length && !note) return null
        return wrap(
          <>
            <Head s={s} lng={lng} id={headId} />
            {schedule && (
              <ol className="lp-steps">
                {schedule.items.map((it) => (
                  <li key={it.id} className="lp-step">
                    <span className="lp-step__pct">{it.pct}%</span>
                    <span>
                      <span className="lp-step__label">{planLabel(it.label, lng) || t('lp.instalment')}</span>
                      <span className="lp-step__due" style={{ display: 'block' }}>
                        {it.due === 'registration' ? t('lp.at_registration') : t('lp.due_by', { date: isoDay(it.due, lng) })}
                      </span>
                    </span>
                  </li>
                ))}
              </ol>
            )}
            {schedule?.higherDeposits.map((h) => (
              <p key={h.pct} className="lp-note">{t('lp.deposit_higher', { rooms: h.roomIds.map(roomName).join(', '), pct: h.pct })}</p>
            ))}
            <Lists lists={s.lists} lng={lng} />
            {note && <p className="lp-note">{note}</p>}
          </>,
        )
      }

      case 'faq': {
        const items = s.faq ?? []
        if (!items.length) return null
        return wrap(
          <>
            <Head s={s} lng={lng} id={headId} />
            <div className="lp-faq">
              {items.map((f, i) => (
                <details key={i}>
                  <summary>{pickLandingText(f.q, lng)}</summary>
                  <div className="lp-faq__a">{pickLandingText(f.a, lng)}</div>
                </details>
              ))}
            </div>
          </>,
        )
      }

      case 'note': {
        const inner = (
          <div>
            <Head s={s} lng={lng} id={headId} />
            {body && <Paragraphs text={body} />}
          </div>
        )
        return wrap(
          <div className="lp-callout">
            {s.image ? (
              <div className="lp-split">
                {inner}
                <figure className="lp-figure"><Photo image={s.image} lng={lng} /></figure>
              </div>
            ) : inner}
          </div>,
          { plain: true },
        )
      }

      case 'contact':
        return wrap(
          <>
            <Head s={s} lng={lng} id={headId} />
            {s.email && (
              <div className="lp-actions">
                <a className="lp-btn lp-btn--ghost" href={`mailto:${s.email}`}>
                  <Mail size={18} aria-hidden="true" /> {s.email}
                </a>
              </div>
            )}
          </>,
        )

      case 'cta': {
        const kicker = pickLandingText(s.kicker, lng)
        const title = pickLandingText(s.title, lng) || heroTitle
        const lead = pickLandingText(s.lead, lng)
        return (
          <section key={s.id} id={`lp-${s.id}`} className="lp-final" aria-labelledby={headId} data-section="cta">
            <div className="lp-wrap">
              {kicker && <p className="lp-kicker">{kicker}</p>}
              <h2 className="lp-h2" id={headId}>{title}</h2>
              {lead && <p className="lp-lead">{lead}</p>}
              <div className="lp-final__actions">
                <CtaButton cta={cta} section="cta" onRegister={onRegister} label={pickLandingText(s.buttonLabel, lng)} />
              </div>
            </div>
          </section>
        )
      }

      default:
        return null
    }
  }

  const first = sections.find((s) => s.type !== 'hero')
  // Zapisy jeszcze nie ruszyły, a landing nie ma nagłówka z odliczaniem → odliczanie i lista zainteresowanych na górze strony.
  const needsSignup = cta.kind === 'countdown' && !(hero && hero.showCountdown !== false)

  return (
    <div className={`lp${showSticky ? ' lp-has-sticky' : ''}`}>
      {first && <a className="lp-skip" href={`#lp-${first.id}`}>{t('lp.skip')}</a>}
      <main>
        {needsSignup && cta.kind === 'countdown' && (
          <div className="lp-signup" id={SIGNUP_ID} style={{ paddingTop: 72 }}>
            <div className="lp-wrap">
              <div className="lp-signup__in">
                <RegistrationCountdown opensAt={cta.opensAt} instanceId={event.id} onOpen={() => { setTick((n) => n + 1); onOpened?.() }} />
              </div>
            </div>
          </div>
        )}
        {sections.map(render)}
      </main>
      <footer className="lp-foot">ICPE Mission</footer>
      {showSticky && (
        <div className={`lp-sticky${stickyOn ? ' lp-sticky--on' : ''}`} aria-hidden={!stickyOn}>
          <div className="lp-sticky__price">
            {cta.kind === 'register' && fromPrice ? (
              <>
                {t('landing.price_from')}
                <strong>{fromPrice} <span style={{ fontFamily: 'inherit', fontSize: 12, fontWeight: 400, color: 'var(--muted)' }}>{t('landing.per_person')}</span></strong>
              </>
            ) : (
              <strong style={{ fontSize: 16, whiteSpace: 'normal' }}>{heroTitle}</strong>
            )}
          </div>
          {stickyOn && <CtaButton cta={cta} section="sticky" onRegister={onRegister} small />}
        </div>
      )}
      {previewNote && <div className="lp-preview" role="status">{previewNote}</div>}
    </div>
  )
}
