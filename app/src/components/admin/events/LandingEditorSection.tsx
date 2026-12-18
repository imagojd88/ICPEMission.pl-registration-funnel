import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import { ArrowDown, ArrowUp, Eye, EyeOff, LayoutTemplate, Plus, Share2, Trash2 } from 'lucide-react'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Textarea from '@/components/ui/Textarea'
import ConfirmDialog from '@/components/admin/ConfirmDialog'
import ImageGalleryPicker from '@/components/admin/ImageGalleryPicker'
import { getEventLanding, getLinkPreviewStatus, refreshLinkPreviews, saveEventLanding, uploadImage, type EventLandingAdmin, type LinkPreviewStatus } from '@/lib/api'
import {
  LANDING_FIELDS, LANDING_LANGS, LANDING_SECTION_LABELS, LANDING_SECTION_TYPES, LANDING_SYSTEM_SECTIONS, isLandingImageSrc, landingExport,
  missingTranslations, normalizeLandingConfig, pickLandingText, publicLandingConfig,
  buildLinkPreview, linkPreviewEventLangs, linkPreviewImageCandidates, linkPreviewSkipReason, LINK_PREVIEW_IMAGE_SPEC,
} from '@icpe/shared'
import type { LandingConfig, LandingImage, LandingLang, LandingSection, LandingSectionType, LandingSeo, LinkPreviewEvent, LText } from '@icpe/shared'

/** Dane eventu z formularza „Edytuj event” — do wyliczenia podglądu linku w panelu. */
export interface LandingEventInfo {
  title?: Record<string, string>
  description?: Record<string, string>
  startsAt?: string
  endsAt?: string
  location?: string
  unlisted?: boolean
  heroImageUrl?: string
}

const LANG_LABEL: Record<LandingLang, string> = { pl: 'PL', en: 'EN', it: 'IT', ko: '한국어', zh: '中文' }

/** Gotowe zestawy treści dostępne pod adresem strony (pliki w `app/public`). */
const STARTERS: Array<{ label: string; url: string }> = [
  { label: 'United In Mission 2027', url: '/events/united-in-mission/landing.json' },
]

const TEXT_LABELS: Record<string, { label: string; long?: boolean; hint?: string }> = {
  kicker: { label: 'Nadtytuł (mały napis nad nagłówkiem)' },
  title: { label: 'Nagłówek' },
  lead: { label: 'Wstęp / krótkie hasło', long: true },
  body: { label: 'Treść (pusta linia = nowy akapit)', long: true },
  note: { label: 'Dopisek drobnym drukiem', long: true },
  dateText: { label: 'Data — własny tekst', hint: 'Puste = data eventu z systemu.' },
  placeText: { label: 'Miejsce — własny tekst', hint: 'Puste = miejsce eventu z systemu.' },
  buttonLabel: { label: 'Napis na przycisku zapisu', hint: 'Puste = „Zapisz się →”.' },
  address: { label: 'Adres' },
}

function setL(t: LText | undefined, lang: LandingLang, value: string): LText | undefined {
  const out: LText = { ...(t ?? {}) }
  if (value.trim()) out[lang] = value
  else delete out[lang]
  return Object.keys(out).length ? out : undefined
}

/** Wymiary pliku zdjęcia (rezerwują miejsce na stronie) — odczyt w przeglądarce; błąd = bez wymiarów. */
function probeImage(src: string): Promise<{ w: number; h: number } | null> {
  return new Promise((resolve) => {
    const im = new Image()
    im.onload = () => resolve(im.naturalWidth > 0 ? { w: im.naturalWidth, h: im.naturalHeight } : null)
    im.onerror = () => resolve(null)
    im.src = src
  })
}

function LField({ label, hint, value, lang, long, onChange }: { label: string; hint?: string; value: LText | undefined; lang: LandingLang; long?: boolean; onChange: (v: LText | undefined) => void }) {
  const cur = value?.[lang] ?? ''
  const fallback = cur ? '' : pickLandingText(value, lang)
  const missing = !cur && !!fallback
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold uppercase tracking-wider flex items-center gap-2 flex-wrap" style={{ color: 'var(--faint)' }}>
        {label} · {LANG_LABEL[lang]}
        {missing && <span className="normal-case tracking-normal px-1.5 py-0.5 rounded" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}>brak tłumaczenia — gość zobaczy wersję zapasową</span>}
      </span>
      {long ? (
        <Textarea rows={Math.min(10, Math.max(3, (cur || fallback).split('\n').length + 1))} value={cur} placeholder={fallback} onChange={(e) => onChange(setL(value, lang, e.target.value))} />
      ) : (
        <Input value={cur} placeholder={fallback} onChange={(e) => onChange(setL(value, lang, e.target.value))} />
      )}
      {hint && <span className="text-xs" style={{ color: 'var(--faint)' }}>{hint}</span>}
    </label>
  )
}

function ImageField({ label, image, lang, withCaption, onChange, onError }: {
  label: string
  image: LandingImage | undefined
  lang: LandingLang
  withCaption?: boolean
  onChange: (im: LandingImage | undefined) => void
  onError: (msg: string) => void
}) {
  const [picker, setPicker] = useState(false)
  const [busy, setBusy] = useState(false)
  // Ostatnio wpisany adres — wymiary doczytane dla starszego adresu (wolniejsza odpowiedź) nie nadpiszą nowszego.
  const latest = useRef('')
  const setSrc = async (src: string) => {
    const clean = src.trim()
    latest.current = clean
    if (!clean) { onChange(undefined); return }
    const base: LandingImage = { ...(image ?? { src: clean }), src: clean }
    delete base.w
    delete base.h
    onChange(base)
    if (isLandingImageSrc(clean)) {
      const dim = await probeImage(clean)
      if (dim && latest.current === clean) onChange({ ...base, ...dim })
    }
  }
  const upload = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    setBusy(true)
    try {
      await setSrc(await uploadImage(f))
    } catch (err: unknown) {
      onError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  const bad = !!image?.src && !isLandingImageSrc(image.src)
  return (
    <div className="flex flex-col gap-2 p-3 rounded-[12px]" style={{ border: '1px solid var(--border)', background: 'var(--surface-2)' }}>
      <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>{label}</span>
      <div className="flex items-start gap-3 flex-wrap">
        {image?.src && !bad && <img src={image.src} alt="" style={{ width: 96, height: 72, objectFit: 'cover', borderRadius: 8, background: 'var(--surface-3)' }} />}
        <div className="flex flex-col gap-2 flex-1" style={{ minWidth: 220 }}>
          <Input value={image?.src ?? ''} placeholder="/events/…/zdjecie.jpg albo https://…" onChange={(e) => { void setSrc(e.target.value) }} />
          <div className="flex items-center gap-2 flex-wrap">
            <label className="text-sm font-semibold px-3 py-1.5 rounded-[10px] cursor-pointer" style={{ border: '1px solid var(--border)', color: 'var(--ink)' }}>
              {busy ? 'Wgrywam…' : 'Wgraj'}
              <input type="file" accept="image/*" className="hidden" onChange={(e) => { void upload(e) }} disabled={busy} />
            </label>
            <Button type="button" variant="outline" size="sm" onClick={() => setPicker(true)}>Z galerii</Button>
            {image?.src && <Button type="button" variant="ghost" size="sm" onClick={() => onChange(undefined)}>Usuń zdjęcie</Button>}
            {image?.w && image?.h && <span className="text-xs" style={{ color: 'var(--faint)' }}>{image.w} × {image.h} px</span>}
          </div>
          {bad && <p className="text-xs" style={{ color: 'var(--err)' }}>Adres musi zaczynać się od „/” (plik strony) albo „https://”.</p>}
        </div>
      </div>
      {image?.src && (
        <>
          {withCaption && <LField label="Podpis" value={image.caption} lang={lang} onChange={(v) => onChange({ ...image, caption: v })} />}
          <LField label="Opis zdjęcia dla czytników ekranu (alt)" hint={withCaption ? 'Puste = podpis.' : undefined} value={image.alt} lang={lang} onChange={(v) => onChange({ ...image, alt: v })} />
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Kadr (opcjonalnie)</span>
            <Input value={image.pos ?? ''} placeholder="np. center 30% (domyślnie środek)" onChange={(e) => onChange({ ...image, pos: e.target.value || undefined })} />
          </label>
        </>
      )}
      {picker && <ImageGalleryPicker onSelect={(url) => { void setSrc(url) }} onClose={() => setPicker(false)} />}
    </div>
  )
}

/** Lista wypunktowań: w edytorze jedna linia = jeden punkt (w wybranym języku). */
function linesOf(items: LText[], lang: LandingLang): string {
  return items.map((it) => it[lang] ?? '').join('\n').replace(/\n+$/, '')
}
function withLines(items: LText[], lang: LandingLang, text: string): LText[] {
  const lines = text.split('\n')
  const n = Math.max(items.length, lines.length)
  const out: LText[] = []
  for (let i = 0; i < n; i++) {
    const t: LText = { ...(items[i] ?? {}) }
    const v = (lines[i] ?? '').trim()
    if (v) t[lang] = v
    else delete t[lang]
    out.push(t)
  }
  while (out.length && Object.keys(out[out.length - 1]).length === 0) out.pop()
  return out
}

function SectionFields({ s, lang, onChange, onError }: { s: LandingSection; lang: LandingLang; onChange: (next: LandingSection) => void; onError: (m: string) => void }) {
  const fields = LANDING_FIELDS[s.type]
  const has = (k: string) => fields.includes(k)
  const set = (patch: Partial<LandingSection>) => {
    const next = { ...s, ...patch } as LandingSection
    for (const k of Object.keys(patch) as Array<keyof LandingSection>) if (next[k] === undefined) delete next[k]
    onChange(next)
  }
  const system = LANDING_SYSTEM_SECTIONS.includes(s.type)
  return (
    <div className="flex flex-col gap-3">
      {system && (
        <p className="text-xs px-3 py-2 rounded-[10px]" style={{ background: 'var(--brand-soft)', color: 'var(--ink)' }}>
          {s.type === 'pricing' && 'Typy zakwaterowania, ceny za cały pobyt na każdym poziomie cen, ceny dzieci i dostępność typów z limitem są pobierane z cennika eventu, w walucie gościa. Tu ustawiasz tylko nagłówek, wstęp i listy tekstowe (np. „W cenie”).'}
          {s.type === 'schedule' && 'Raty (procent, nazwa, termin) i wyższy zadatek dla wybranych typów zakwaterowania są pobierane z harmonogramu wpłat eventu. Tu ustawiasz tylko nagłówek, wstęp i zasady tekstowe.'}
          {s.type === 'speakers' && 'Karty osób (zdjęcie, imiona, notka) są pobierane z „Gości specjalnych” tego eventu — edytujesz je w sekcji „Goście specjalni” powyżej. Tu ustawiasz nagłówek, wstęp i tekst karty „kolejnych gości ogłosimy wkrótce” (pole „Dopisek”).'}
        </p>
      )}
      {(['kicker', 'title', 'dateText', 'placeText', 'lead', 'body', 'address', 'note', 'buttonLabel'] as const).filter(has).map((k) => (
        <LField
          key={k}
          label={s.type === 'speakers' && k === 'note' ? 'Karta „kolejni goście wkrótce” (puste = bez karty)' : TEXT_LABELS[k].label}
          hint={TEXT_LABELS[k].hint}
          long={TEXT_LABELS[k].long}
          value={s[k]}
          lang={lang}
          onChange={(v) => set({ [k]: v } as Partial<LandingSection>)}
        />
      ))}
      {has('showCountdown') && (
        <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>
          <input type="checkbox" className="accent-[var(--brand)] w-4 h-4" checked={s.showCountdown !== false} onChange={(e) => set({ showCountdown: e.target.checked })} />
          Przed startem zapisów pokaż pod nagłówkiem odliczanie i zapis na listę oczekującą
        </label>
      )}
      {has('showSpots') && (
        <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>
          <input type="checkbox" className="accent-[var(--brand)] w-4 h-4" checked={s.showSpots === true} onChange={(e) => set({ showSpots: e.target.checked })} />
          Po otwarciu zapisów pokaż pod nagłówkiem licznik wolnych miejsc (gdy event ma limit miejsc)
        </label>
      )}
      {has('mapUrl') && (
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Link do mapy (np. Mapy Google)</span>
          <Input value={s.mapUrl ?? ''} placeholder="https://www.google.com/maps/…" onChange={(e) => set({ mapUrl: e.target.value.trim() || undefined })} />
          <span className="text-xs" style={{ color: 'var(--faint)' }}>Na stronie jest to zwykły przycisk-link — mapa nie jest osadzana.</span>
        </label>
      )}
      {has('email') && (
        <label className="flex flex-col gap-1.5">
          <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Adres e-mail do kontaktu</span>
          <Input type="email" value={s.email ?? ''} placeholder="info@icpemission.pl" onChange={(e) => set({ email: e.target.value.trim() || undefined })} />
        </label>
      )}
      {has('image') && <ImageField label={s.type === 'hero' ? 'Zdjęcie tła nagłówka' : 'Zdjęcie'} image={s.image} lang={lang} onChange={(im) => set({ image: im })} onError={onError} />}

      {has('facts') && (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Fakty w skrócie (duży napis + opis) · {LANG_LABEL[lang]}</span>
          {(s.facts ?? []).map((f, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input value={f.value[lang] ?? ''} placeholder={pickLandingText(f.value, lang) || 'np. 5 nocy'} onChange={(e) => set({ facts: (s.facts ?? []).map((x, j) => (j === i ? { ...x, value: setL(x.value, lang, e.target.value) ?? {} } : x)) })} />
              <Input value={f.label?.[lang] ?? ''} placeholder={pickLandingText(f.label, lang) || 'opis'} onChange={(e) => set({ facts: (s.facts ?? []).map((x, j) => (j === i ? { ...x, label: setL(x.label, lang, e.target.value) } : x)) })} />
              <button type="button" aria-label="Usuń fakt" className="p-2" style={{ color: 'var(--err)' }} onClick={() => set({ facts: (s.facts ?? []).filter((_, j) => j !== i) })}><Trash2 size={15} /></button>
            </div>
          ))}
          <div><Button type="button" variant="outline" size="sm" onClick={() => set({ facts: [...(s.facts ?? []), { value: {} }] })}><Plus size={14} /> Dodaj fakt</Button></div>
        </div>
      )}

      {has('lists') && (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Listy wypunktowań · {LANG_LABEL[lang]}</span>
          {(s.lists ?? []).map((l, i) => {
            const miss = l.items.filter((it) => !it[lang] && Object.keys(it).length > 0).length
            return (
              <div key={i} className="flex flex-col gap-2 p-3 rounded-[12px]" style={{ border: '1px solid var(--border)', background: 'var(--surface-2)' }}>
                <div className="flex items-center gap-2">
                  <Input value={l.title?.[lang] ?? ''} placeholder={pickLandingText(l.title, lang) || 'Tytuł listy (opcjonalnie)'} onChange={(e) => set({ lists: (s.lists ?? []).map((x, j) => (j === i ? { ...x, title: setL(x.title, lang, e.target.value) } : x)) })} />
                  <button type="button" aria-label="Usuń listę" className="p-2" style={{ color: 'var(--err)' }} onClick={() => set({ lists: (s.lists ?? []).filter((_, j) => j !== i) })}><Trash2 size={15} /></button>
                </div>
                <Textarea
                  rows={Math.max(3, l.items.length + 1)}
                  value={linesOf(l.items, lang)}
                  placeholder={l.items.map((it) => pickLandingText(it, lang)).join('\n') || 'Jeden punkt w każdej linii'}
                  onChange={(e) => set({ lists: (s.lists ?? []).map((x, j) => (j === i ? { ...x, items: withLines(x.items, lang, e.target.value) } : x)) })}
                />
                <span className="text-xs" style={{ color: miss ? 'var(--warn)' : 'var(--faint)' }}>
                  Jedna linia = jeden punkt; kolejność linii musi być taka sama w każdym języku.{miss ? ` Brak tłumaczenia ${miss} z ${l.items.length} punktów.` : ''}
                </span>
              </div>
            )
          })}
          <div><Button type="button" variant="outline" size="sm" onClick={() => set({ lists: [...(s.lists ?? []), { items: [] }] })}><Plus size={14} /> Dodaj listę</Button></div>
        </div>
      )}

      {has('faq') && (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Pytania i odpowiedzi · {LANG_LABEL[lang]}</span>
          {(s.faq ?? []).map((f, i) => (
            <div key={i} className="flex flex-col gap-2 p-3 rounded-[12px]" style={{ border: '1px solid var(--border)', background: 'var(--surface-2)' }}>
              <div className="flex items-center gap-2">
                <Input value={f.q[lang] ?? ''} placeholder={pickLandingText(f.q, lang) || 'Pytanie'} onChange={(e) => set({ faq: (s.faq ?? []).map((x, j) => (j === i ? { ...x, q: setL(x.q, lang, e.target.value) ?? {} } : x)) })} />
                <button type="button" aria-label="Wyżej" className="p-2" disabled={i === 0} onClick={() => { const a = [...(s.faq ?? [])]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; set({ faq: a }) }}><ArrowUp size={15} /></button>
                <button type="button" aria-label="Niżej" className="p-2" disabled={i === (s.faq ?? []).length - 1} onClick={() => { const a = [...(s.faq ?? [])]; [a[i + 1], a[i]] = [a[i], a[i + 1]]; set({ faq: a }) }}><ArrowDown size={15} /></button>
                <button type="button" aria-label="Usuń pytanie" className="p-2" style={{ color: 'var(--err)' }} onClick={() => set({ faq: (s.faq ?? []).filter((_, j) => j !== i) })}><Trash2 size={15} /></button>
              </div>
              <Textarea rows={4} value={f.a[lang] ?? ''} placeholder={pickLandingText(f.a, lang) || 'Odpowiedź'} onChange={(e) => set({ faq: (s.faq ?? []).map((x, j) => (j === i ? { ...x, a: setL(x.a, lang, e.target.value) ?? {} } : x)) })} />
            </div>
          ))}
          <div><Button type="button" variant="outline" size="sm" onClick={() => set({ faq: [...(s.faq ?? []), { q: {}, a: {} }] })}><Plus size={14} /> Dodaj pytanie</Button></div>
          <span className="text-xs" style={{ color: 'var(--faint)' }}>Pytanie bez treści pytania albo odpowiedzi w żadnym języku nie zostanie zapisane.</span>
        </div>
      )}

      {has('gallery') && (
        <div className="flex flex-col gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Galeria zdjęć (pierwsze zdjęcie jest największe)</span>
          {(s.gallery ?? []).map((im, i) => (
            <div key={i} className="flex flex-col gap-1">
              <ImageField
                label={`Zdjęcie ${i + 1}`}
                image={im}
                lang={lang}
                withCaption
                onError={onError}
                onChange={(next) => set({ gallery: next ? (s.gallery ?? []).map((x, j) => (j === i ? next : x)) : (s.gallery ?? []).filter((_, j) => j !== i) })}
              />
              <div className="flex items-center gap-1">
                <button type="button" aria-label="Zdjęcie wyżej" className="p-1.5" disabled={i === 0} onClick={() => { const a = [...(s.gallery ?? [])]; [a[i - 1], a[i]] = [a[i], a[i - 1]]; set({ gallery: a }) }}><ArrowUp size={15} /></button>
                <button type="button" aria-label="Zdjęcie niżej" className="p-1.5" disabled={i === (s.gallery ?? []).length - 1} onClick={() => { const a = [...(s.gallery ?? [])]; [a[i + 1], a[i]] = [a[i], a[i + 1]]; set({ gallery: a }) }}><ArrowDown size={15} /></button>
              </div>
            </div>
          ))}
          <div><Button type="button" variant="outline" size="sm" onClick={() => set({ gallery: [...(s.gallery ?? []), { src: '' }] })}><Plus size={14} /> Dodaj zdjęcie</Button></div>
        </div>
      )}

      {has('people') && (s.people ?? []).length > 0 && (
        <div className="flex flex-col gap-2 p-3 rounded-[12px]" style={{ border: '1px solid var(--border)', background: 'var(--surface-2)' }}>
          <p className="text-sm" style={{ color: 'var(--ink)' }}>
            Lista zapasowa z wczytanej treści: {(s.people ?? []).map((p) => pickLandingText(p.name, 'pl')).join(' · ')}.
          </p>
          <p className="text-xs" style={{ color: 'var(--faint)' }}>
            Jest pokazywana TYLKO wtedy, gdy event nie ma żadnego wpisu w „Gościach specjalnych”. Gdy event ma gości — strona pokazuje ich, a ta lista jest pomijana (nic się nie dubluje).
          </p>
          <div><Button type="button" variant="outline" size="sm" onClick={() => set({ people: undefined })}>Usuń listę zapasową</Button></div>
        </div>
      )}
    </div>
  )
}

/**
 * „Podgląd linku” — co pokaże WhatsApp, Messenger, iMessage, Facebook, Telegram, LinkedIn i X po wklejeniu adresu
 * eventu. Pola zapisują się razem ze stroną wydarzenia (`config.seo`); pliki dla robotów powstają przy buildzie frontu.
 */
function LinkPreviewBlock({ config, enabled, lang, slug, locales, eventInfo, dirty, onSeo }: {
  config: LandingConfig
  enabled: boolean
  lang: LandingLang
  slug: string
  locales: string[]
  eventInfo?: LandingEventInfo
  dirty: boolean
  onSeo: (seo: LandingSeo | undefined) => void
}) {
  const seo = config.seo ?? {}
  const setSeo = (patch: Partial<LandingSeo>) => {
    const next: LandingSeo = { ...seo, ...patch }
    for (const k of Object.keys(next) as Array<keyof LandingSeo>) if (next[k] === undefined || next[k] === '') delete next[k]
    onSeo(Object.keys(next).length ? next : undefined)
  }
  const eventLangs = linkPreviewEventLangs(locales)
  // Rodzic przekazuje nowy obiekt przy każdym odświeżeniu formularza → porównujemy po treści.
  const infoKey = JSON.stringify(eventInfo ?? null)
  const localesKey = locales.join(',')
  const landing = useMemo(() => (enabled ? publicLandingConfig(config) : null), [enabled, config])
  const ev: LinkPreviewEvent = useMemo(() => {
    const info = JSON.parse(infoKey) as LandingEventInfo | null
    return {
      slug,
      title: info?.title,
      description: info?.description,
      startsAt: info?.startsAt || null,
      endsAt: info?.endsAt || null,
      location: info?.location ?? '',
      locales: localesKey.split(','),
      unlisted: info?.unlisted === true,
      theme: { heroImageUrl: info?.heroImageUrl || null },
      landing,
    }
  }, [slug, infoKey, localesKey, landing])
  const skip = linkPreviewSkipReason(ev)
  const candidates = useMemo(() => linkPreviewImageCandidates(ev), [ev])
  const preview = useMemo(() => buildLinkPreview(ev, { siteUrl: window.location.origin }), [ev])

  // Wymiary wpisanego obrazu (podpowiedź: zalecane 1200 × 630).
  const [dim, setDim] = useState<{ src: string; w: number; h: number } | null>(null)
  const seoImage = seo.image ?? ''
  useEffect(() => {
    let off = false
    if (!seoImage || !isLandingImageSrc(seoImage)) { setDim(null); return }
    void probeImage(seoImage).then((d) => { if (!off) setDim(d ? { src: seoImage, ...d } : null) })
    return () => { off = true }
  }, [seoImage])

  const [status, setStatus] = useState<LinkPreviewStatus | null>(null)
  const [statusError, setStatusError] = useState(false)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  useEffect(() => {
    getLinkPreviewStatus().then(setStatus).catch(() => setStatusError(true))
  }, [])
  const refresh = async () => {
    setBusy(true)
    setNote(null)
    try {
      const st = await refreshLinkPreviews()
      setStatus(st)
      setNote(st.outcome === 'scheduled'
        ? 'Przebudowa strony zlecona. Nowy podgląd będzie gotowy za kilka minut (tyle trwa wdrożenie frontu na Render).'
        : 'Na serwerze nie ustawiono adresu Deploy Hook frontu (FRONTEND_DEPLOY_HOOK_URL) — podgląd odświeży się przy następnym wdrożeniu strony. Instrukcja: „Pomoc” ▸ „Podgląd linku w WhatsAppie i Messengerze”.')
    } catch (e: unknown) {
      setNote(`Nie udało się zlecić odświeżenia: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(false)
    }
  }

  const label = 'text-xs font-semibold uppercase tracking-wider'
  const usesOwnImage = !!seoImage && candidates[0]?.src === seoImage
  return (
    <div className="flex flex-col gap-3 p-4 rounded-[12px]" style={{ border: '1px solid var(--border)', background: 'var(--surface-2)' }}>
      <p className="font-bold text-sm flex items-center gap-2" style={{ color: 'var(--ink)' }}><Share2 size={15} /> Podgląd linku (WhatsApp, Messenger, Facebook…)</p>
      <p className="text-xs" style={{ color: 'var(--muted)' }}>
        Tak wygląda adres <code>/r/{slug}</code> wklejony w komunikatorze: tytuł, opis i obraz. Komunikator nie zna języka odbiorcy — pokazuje JEDNĄ wersję, w języku wybranym niżej.
        Pola zapisują się przyciskiem „Zapisz stronę wydarzenia”; podgląd u odbiorców zmienia się dopiero po przebudowie strony (kilka minut).
      </p>

      <label className="flex flex-col gap-1.5" style={{ maxWidth: 320 }}>
        <span className={label} style={{ color: 'var(--faint)' }}>Język podglądu</span>
        <select
          value={seo.lang && eventLangs.includes(seo.lang) ? seo.lang : ''}
          onChange={(e) => setSeo({ lang: (e.target.value || undefined) as LandingLang | undefined })}
          className="rounded-[12px] px-3 py-2 text-sm"
          style={{ border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)' }}
        >
          <option value="">Automatycznie — pierwszy język eventu ({LANG_LABEL[eventLangs[0]]})</option>
          {eventLangs.map((l) => <option key={l} value={l}>{LANG_LABEL[l]}</option>)}
        </select>
      </label>

      <LField label="Tytuł podglądu" hint="Puste = tytuł z nagłówka strony wydarzenia (a gdy go nie ma — nazwa eventu)." value={seo.title} lang={lang} onChange={(v) => setSeo({ title: v })} />
      <LField label="Opis podglądu" long hint="1–2 zdania, bez cen. Data i miejsce są dopisywane na początku automatycznie (chyba że Twój tekst już je zawiera); całość jest skracana do ok. 160 znaków. Puste = hasło z nagłówka." value={seo.description} lang={lang} onChange={(v) => setSeo({ description: v })} />
      <label className="flex flex-col gap-1.5">
        <span className={label} style={{ color: 'var(--faint)' }}>Obraz podglądu (adres)</span>
        <Input value={seoImage} placeholder={`/events/${slug}/og.jpg albo https://…`} onChange={(e) => setSeo({ image: e.target.value.trim() || undefined })} />
        <span className="text-xs" style={{ color: 'var(--faint)' }}>
          Zalecane: {LINK_PREVIEW_IMAGE_SPEC.w} × {LINK_PREVIEW_IMAGE_SPEC.h} px, JPEG, do ok. {Math.round(LINK_PREVIEW_IMAGE_SPEC.maxBytes / 1000)} kB (WhatsApp pomija zbyt ciężkie obrazy). Adres: ścieżka pliku strony zaczynająca się od „/” albo „https://”.
          Puste = kolejno: plik <code>/events/{slug}/og.jpg</code> (jeśli jest na stronie), zdjęcie nagłówka, obraz domyślny ICPE.
        </span>
        {seoImage && !isLandingImageSrc(seoImage) && <span className="text-xs" style={{ color: 'var(--err)' }}>Adres musi zaczynać się od „/” albo „https://” — taki obraz zostanie pominięty.</span>}
        {dim && dim.src === seoImage && (dim.w !== LINK_PREVIEW_IMAGE_SPEC.w || dim.h !== LINK_PREVIEW_IMAGE_SPEC.h) && (
          <span className="text-xs" style={{ color: 'var(--warn)' }}>Ten obraz ma {dim.w} × {dim.h} px — komunikator przytnie go do swoich proporcji. Najlepiej przygotować kadr {LINK_PREVIEW_IMAGE_SPEC.w} × {LINK_PREVIEW_IMAGE_SPEC.h}.</span>
        )}
        {seoImage && isLandingImageSrc(seoImage) && !usesOwnImage && (
          <span className="text-xs" style={{ color: 'var(--faint)' }}>To ten sam plik co zdjęcie nagłówka — jeśli na stronie jest gotowy kadr <code>/events/{slug}/og.jpg</code>, podgląd użyje kadru.</span>
        )}
      </label>

      <div className="flex flex-col gap-2">
        <span className={label} style={{ color: 'var(--faint)' }}>Podgląd (przybliżony){dirty ? ' — z niezapisanymi zmianami' : ''}</span>
        {skip ? (
          <p className="text-sm" style={{ color: 'var(--warn)' }}>Ten event nie dostanie własnego podglądu ({skip}) — link pokaże ogólny podgląd „ICPE Mission — Event registration”.</p>
        ) : (
          <div className="rounded-[12px] overflow-hidden" style={{ border: '1px solid var(--border)', background: 'var(--surface)', maxWidth: 420 }}>
            {preview.image && <img src={preview.image} alt="" style={{ width: '100%', aspectRatio: '1200 / 630', objectFit: 'cover', display: 'block', background: 'var(--surface-3)' }} />}
            <div className="px-3 py-2 flex flex-col gap-0.5">
              <span className="text-sm font-bold" style={{ color: 'var(--ink)' }}>{preview.title}</span>
              <span className="text-xs" style={{ color: 'var(--muted)' }}>{preview.description}</span>
              <span className="text-xs" style={{ color: 'var(--faint)' }}>{window.location.host}</span>
            </div>
          </div>
        )}
        <p className="text-xs" style={{ color: 'var(--faint)' }}>
          {!enabled && 'Strona wydarzenia jest wyłączona — podgląd bierze nazwę, datę, miejsce i zdjęcie z ustawień eventu (pola powyżej zaczną działać po włączeniu strony). '}
          Obraz: strona bierze pierwszy plik z listy, który naprawdę istnieje — {candidates.map((c) => c.src).join(' → ')}. Każdy komunikator przycina obraz i skraca tekst po swojemu.
        </p>
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <Button type="button" variant="outline" size="sm" onClick={() => { void refresh() }} disabled={busy || dirty || statusError}>{busy ? 'Zlecam…' : 'Odśwież podgląd linku teraz'}</Button>
        <span className="text-xs" style={{ color: 'var(--faint)' }}>
          {statusError && 'Serwer nie obsługuje jeszcze odświeżania podglądu (wymaga wdrożenia API). '}
          {dirty && !statusError && 'Najpierw zapisz stronę wydarzenia. '}
          {status && !status.configured && 'Automatyczne odświeżanie nie jest ustawione (brak FRONTEND_DEPLOY_HOOK_URL na serwerze) — podgląd zmieni się przy następnym wdrożeniu strony. '}
          {status?.configured && 'Po zapisaniu zmian w tych polach albo w nagłówku strona przebudowuje się sama; przycisk służy do wymuszenia (np. po zmianie nazwy, daty albo widoczności eventu). '}
          {status?.pending && 'Przebudowa jest zaplanowana. '}
          {status?.lastRequestedAt && `Ostatnie zlecenie: ${new Date(status.lastRequestedAt).toLocaleString('pl-PL')}${status.lastError ? ` — błąd: ${status.lastError}` : status.lastStatus ? ` — przyjęte (HTTP ${status.lastStatus})` : ''}.`}
        </span>
      </div>
      {note && <p className="text-sm" role="status" style={{ color: 'var(--ink)' }}>{note}</p>}
    </div>
  )
}

/**
 * „Edytuj event” ▸ „Strona wydarzenia (landing page)”: gotowe sekcje, kolejność, widoczność, treść w pięciu językach,
 * zdjęcia, podgląd, import / eksport JSON. Zapis osobną trasą API z własnym numerem wersji (`rev`) —
 * niezależnie od „Zapisz zmiany” eventu i od cennika; zapis ze starej karty dostaje 409.
 */
export default function LandingEditorSection({ instanceId, slug, locales, eventInfo }: { instanceId: string; slug: string; locales: string[]; eventInfo?: LandingEventInfo }) {
  const [loaded, setLoaded] = useState<EventLandingAdmin | null>(null)
  const [config, setConfig] = useState<LandingConfig>({ version: 1, sections: [] })
  const [enabled, setEnabled] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [conflict, setConflict] = useState(false)
  const [info, setInfo] = useState<string | null>(null)
  const [problems, setProblems] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [lang, setLang] = useState<LandingLang>('pl')
  const [openId, setOpenId] = useState<string | null>(null)
  const [addType, setAddType] = useState<LandingSectionType>('note')
  const [askDelete, setAskDelete] = useState<string | null>(null)
  const [pendingImport, setPendingImport] = useState<{ config: LandingConfig; problems: string[]; source: string } | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const eventLangs = useMemo(() => LANDING_LANGS.filter((l) => l === 'pl' || l === 'en' || locales.includes(l)), [locales])

  const apply = useCallback((v: EventLandingAdmin) => {
    setLoaded(v)
    setConfig(v.config)
    setEnabled(v.enabled)
    setDirty(false)
    setConflict(false)
  }, [])
  const load = useCallback(() => {
    setError(null)
    getEventLanding(instanceId).then(apply).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }, [instanceId, apply])
  useEffect(() => { load() }, [load])

  // Ostrzeżenie przeglądarki przy zamykaniu karty z niezapisaną treścią.
  useEffect(() => {
    if (!dirty) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  const change = (next: LandingConfig) => { setConfig(next); setDirty(true); setInfo(null) }
  const patchSection = (id: string, next: LandingSection) => change({ ...config, sections: config.sections.map((s) => (s.id === id ? next : s)) })
  const move = (i: number, d: number) => {
    const a = [...config.sections]
    const j = i + d
    if (j < 0 || j >= a.length) return
    ;[a[i], a[j]] = [a[j], a[i]]
    change({ ...config, sections: a })
  }
  const addSection = () => {
    const ids = new Set(config.sections.map((s) => s.id))
    let id: string = addType
    for (let n = 2; ids.has(id); n++) id = `${addType}-${n}`
    change({ ...config, sections: [...config.sections, { id, type: addType, visible: true }] })
    setOpenId(id)
  }

  async function save(): Promise<boolean> {
    if (!loaded) return false
    setBusy(true)
    setError(null)
    setInfo(null)
    try {
      const res = await saveEventLanding(instanceId, { rev: loaded.rev, enabled, config })
      apply(res)
      setProblems(res.problems ?? [])
      const lp = res.linkPreview === 'scheduled'
        ? ' Podgląd linku (WhatsApp, Messenger…) odświeży się sam za kilka minut — strona właśnie się przebudowuje.'
        : res.linkPreview === 'not-configured'
          ? ' Uwaga: podgląd linku (WhatsApp, Messenger…) zmieni się dopiero przy następnym wdrożeniu strony — na serwerze nie ustawiono Deploy Hooka frontu.'
          : ''
      setInfo(`Zapisano (wersja ${res.rev}). ${res.enabled ? 'Strona wydarzenia jest włączona.' : 'Strona wydarzenia jest wyłączona — goście widzą dotychczasową stronę zapisu.'}${lp}`)
      return true
    } catch (e: unknown) {
      const status = (e as { status?: number } | null)?.status
      setConflict(status === 409)
      setError(e instanceof Error ? e.message : String(e))
      return false
    } finally {
      setBusy(false)
    }
  }

  const previewUrl = `${window.location.origin}/r/${encodeURIComponent(loaded?.slug || slug)}?preview=landing`
  async function preview() {
    // Podgląd pokazuje ZAPISANĄ wersję → najpierw zapis (gdy są zmiany). Okno otwieramy od razu (blokada wyskakujących okien).
    const w = window.open('about:blank', '_blank')
    const ok = dirty ? await save() : true
    if (!ok) { w?.close(); return }
    if (w) w.location.href = previewUrl
    else window.location.href = previewUrl
  }

  function exportJson() {
    const doc = landingExport(config, { slug: loaded?.slug || slug, exportedAt: new Date().toISOString() })
    const blob = new Blob([`${JSON.stringify(doc, null, 2)}\n`], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `landing-${loaded?.slug || slug}.json`
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
  }

  function offerImport(raw: unknown, source: string) {
    const norm = normalizeLandingConfig(raw)
    if (!norm.config.sections.length) {
      setError(`Plik „${source}” nie zawiera sekcji strony wydarzenia. ${norm.problems.join(' ')}`)
      return
    }
    setError(null)
    setPendingImport({ config: norm.config, problems: norm.problems, source })
  }
  async function importFile(e: ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try {
      offerImport(JSON.parse(await f.text()), f.name)
    } catch {
      setError(`Nie udało się odczytać pliku „${f.name}” — to nie jest poprawny JSON.`)
    }
  }
  async function loadStarter(st: { label: string; url: string }) {
    setError(null)
    try {
      const res = await fetch(st.url, { cache: 'no-store' })
      if (!res.ok) throw new Error(String(res.status))
      offerImport(await res.json(), st.label)
    } catch {
      setError(`Nie udało się wczytać treści startowej „${st.label}” (${st.url}).`)
    }
  }

  const totals = useMemo(() => {
    const out: Record<string, number> = {}
    for (const l of eventLangs) out[l] = 0
    for (const s of config.sections) {
      if (!s.visible) continue
      const m = missingTranslations(s, eventLangs)
      for (const l of eventLangs) out[l] += m[l] ?? 0
    }
    return out
  }, [config, eventLangs])

  return (
    <div className="rounded-[15px] border overflow-hidden" style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: '0 2px 12px rgba(0,0,0,0.06)' }}>
      <div className="px-5 py-3 flex items-center gap-2" style={{ borderBottom: '1px solid var(--border)' }}>
        <LayoutTemplate size={16} />
        <p className="font-bold text-sm" style={{ color: 'var(--ink)' }}>Strona wydarzenia (landing page)</p>
        {dirty && <span className="text-xs font-semibold px-2 py-0.5 rounded-full" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}>niezapisane zmiany</span>}
      </div>
      <div className="px-5 py-4 flex flex-col gap-4">
        <p className="text-xs" style={{ color: 'var(--muted)' }}>
          Strona prezentująca wydarzenie i ośrodek pod adresem eventu (<code>/r/{loaded?.slug || slug}</code>): nagłówek ze zdjęciem, opis, wykładowcy, galeria, cennik z systemu, harmonogram wpłat, FAQ.
          Przycisk „Zapisz się” otwiera formularz (<code>/r/{loaded?.slug || slug}#rejestracja</code>). Wyłączona = goście widzą dotychczasową stronę zapisu, bez żadnej zmiany.
          Ta sekcja ma WŁASNY przycisk zapisu — „Zapisz zmiany” na dole formularza jej nie zapisuje.
        </p>
        {error && (
          <div className="px-4 py-3 rounded-[12px] text-sm flex flex-col gap-2" role="alert" style={{ background: 'var(--err-soft)', color: 'var(--err)', border: '1px solid var(--err)' }}>
            {error}
            {conflict && (
              <div className="flex items-center gap-2 flex-wrap">
                <Button type="button" variant="outline" size="sm" onClick={exportJson}>Najpierw pobierz moją wersję (JSON)</Button>
                <Button type="button" variant="outline" size="sm" onClick={load}>Wczytaj aktualną wersję z serwera</Button>
              </div>
            )}
          </div>
        )}
        {info && <p className="text-sm" role="status" style={{ color: 'var(--ok)' }}>{info}</p>}
        {problems.length > 0 && (
          <div className="px-4 py-3 rounded-[12px] text-sm" style={{ background: 'var(--warn-soft)', color: 'var(--ink)', border: '1px solid var(--warn)' }}>
            Przy zapisie pominięto: {problems.join(' ')}
          </div>
        )}
        {loaded === null && !error && <p className="text-sm" style={{ color: 'var(--faint)' }}>Wczytywanie…</p>}

        {loaded !== null && (
          <>
            <label className="flex items-center gap-2 text-sm font-medium" style={{ color: 'var(--ink)' }}>
              <input type="checkbox" className="accent-[var(--brand)] w-4 h-4" checked={enabled} onChange={(e) => { setEnabled(e.target.checked); setDirty(true) }} />
              Strona wydarzenia włączona
            </label>

            <div className="flex items-center gap-2 flex-wrap">
              <Button type="button" onClick={() => { void save() }} disabled={busy || !dirty}>{busy ? 'Zapisuję…' : 'Zapisz stronę wydarzenia'}</Button>
              <Button type="button" variant="outline" onClick={() => { void preview() }} disabled={busy || config.sections.length === 0}>{dirty ? 'Zapisz i otwórz podgląd' : 'Podgląd'}</Button>
              <Button type="button" variant="outline" onClick={exportJson} disabled={config.sections.length === 0}>Eksportuj JSON</Button>
              <Button type="button" variant="outline" onClick={() => fileRef.current?.click()}>Importuj JSON</Button>
              <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={(e) => { void importFile(e) }} />
              {STARTERS.map((st) => (
                <Button key={st.url} type="button" variant="outline" onClick={() => { void loadStarter(st) }}>Wczytaj treść startową: {st.label}</Button>
              ))}
            </div>
            <p className="text-xs" style={{ color: 'var(--faint)' }}>
              Podgląd otwiera zapisaną wersję w nowej karcie (także gdy strona jest wyłączona) — działa tylko w przeglądarce zalogowanej do panelu.
              {loaded.updatedAt && ` Ostatni zapis: ${new Date(loaded.updatedAt).toLocaleString('pl-PL')}${loaded.updatedBy ? ` · ${loaded.updatedBy}` : ''} · wersja ${loaded.rev}.`}
            </p>

            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--faint)' }}>Język treści strony wydarzenia</span>
              {LANDING_LANGS.map((l) => {
                const inEvent = eventLangs.includes(l)
                const miss = inEvent ? totals[l] ?? 0 : 0
                return (
                  <button
                    key={l}
                    type="button"
                    onClick={() => setLang(l)}
                    aria-pressed={lang === l}
                    className="text-xs font-semibold px-3 py-1.5 rounded-full"
                    style={{ background: lang === l ? 'var(--brand)' : 'var(--surface-2)', color: lang === l ? '#fff' : 'var(--ink)', border: '1px solid var(--border)', opacity: inEvent ? 1 : 0.6 }}
                    title={inEvent ? (miss ? `Brakuje ${miss} tłumaczeń w widocznych sekcjach` : 'Komplet tłumaczeń') : 'Ten język nie jest włączony w evencie — goście go nie zobaczą'}
                  >
                    {LANG_LABEL[l]}{inEvent && miss > 0 ? ` · brak ${miss}` : ''}{!inEvent ? ' (wyłączony)' : ''}
                  </button>
                )
              })}
            </div>
            <p className="text-xs" style={{ color: 'var(--faint)' }}>
              Te zakładki dotyczą tylko tej sekcji (pasek „Język treści” u góry formularza zmienia pola eventu, nie strony wydarzenia). Brak tłumaczenia nie psuje strony: gość widzi wtedy wersję angielską, a gdy i jej nie ma — polską. Język ZH (i każdy inny) pojawia się w przełączniku na stronie tylko, gdy jest włączony w „Językach” eventu.
            </p>

            {config.sections.length === 0 && (
              <p className="text-sm" style={{ color: 'var(--muted)' }}>Strona nie ma jeszcze sekcji. Wczytaj treść startową, zaimportuj plik JSON albo dodaj sekcje poniżej.</p>
            )}

            <div className="flex flex-col gap-2">
              {config.sections.map((s, i) => {
                const miss = missingTranslations(s, eventLangs)
                const missSum = eventLangs.reduce((n, l) => n + (miss[l] ?? 0), 0)
                const open = openId === s.id
                const title = pickLandingText(s.title, 'pl')
                return (
                  <div key={s.id} className="rounded-[12px]" style={{ border: '1px solid var(--border)', opacity: s.visible ? 1 : 0.7 }}>
                    <div className="flex items-center gap-1 px-2 py-2 flex-wrap">
                      <button type="button" aria-label="Sekcja wyżej" className="p-1.5 disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp size={16} /></button>
                      <button type="button" aria-label="Sekcja niżej" className="p-1.5 disabled:opacity-30" disabled={i === config.sections.length - 1} onClick={() => move(i, 1)}><ArrowDown size={16} /></button>
                      <button
                        type="button"
                        className="p-1.5"
                        aria-pressed={s.visible}
                        aria-label={s.visible ? 'Sekcja widoczna — kliknij, żeby ukryć' : 'Sekcja ukryta — kliknij, żeby pokazać'}
                        title={s.visible ? 'Widoczna' : 'Ukryta'}
                        style={{ color: s.visible ? 'var(--ok)' : 'var(--faint)' }}
                        onClick={() => patchSection(s.id, { ...s, visible: !s.visible })}
                      >
                        {s.visible ? <Eye size={16} /> : <EyeOff size={16} />}
                      </button>
                      <button type="button" className="flex-1 text-left text-sm px-1" style={{ color: 'var(--ink)', minWidth: 160 }} onClick={() => setOpenId(open ? null : s.id)} aria-expanded={open}>
                        <strong>{LANDING_SECTION_LABELS[s.type]}</strong>
                        {title && <span style={{ color: 'var(--muted)' }}> · {title.slice(0, 60)}</span>}
                        {!s.visible && <span style={{ color: 'var(--faint)' }}> · ukryta</span>}
                        {LANDING_SYSTEM_SECTIONS.includes(s.type) && <span style={{ color: 'var(--brand)' }}> · dane z systemu</span>}
                      </button>
                      {missSum > 0 && (
                        <span className="text-xs px-2 py-0.5 rounded-full" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }} title="Brakujące tłumaczenia w językach eventu">
                          {eventLangs.filter((l) => (miss[l] ?? 0) > 0).map((l) => `${LANG_LABEL[l]} ${miss[l]}`).join(' · ')}
                        </span>
                      )}
                      <Button type="button" variant="outline" size="sm" onClick={() => setOpenId(open ? null : s.id)}>{open ? 'Zwiń' : 'Edytuj'}</Button>
                      <button type="button" aria-label="Usuń sekcję" className="p-1.5" style={{ color: 'var(--err)' }} onClick={() => setAskDelete(s.id)}><Trash2 size={16} /></button>
                    </div>
                    {open && (
                      <div className="px-3 pb-3 pt-1" style={{ borderTop: '1px solid var(--border)' }}>
                        <SectionFields s={s} lang={lang} onChange={(next) => patchSection(s.id, next)} onError={setError} />
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <select
                value={addType}
                onChange={(e) => setAddType(e.target.value as LandingSectionType)}
                className="rounded-[12px] px-3 py-2 text-sm"
                style={{ border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--ink)' }}
                aria-label="Typ nowej sekcji"
              >
                {LANDING_SECTION_TYPES.map((tp) => <option key={tp} value={tp}>{LANDING_SECTION_LABELS[tp]}</option>)}
              </select>
              <Button type="button" variant="outline" onClick={addSection}><Plus size={14} /> Dodaj sekcję</Button>
            </div>

            <LinkPreviewBlock
              config={config}
              enabled={enabled}
              lang={lang}
              slug={loaded.slug || slug}
              locales={locales}
              eventInfo={eventInfo}
              dirty={dirty}
              onSeo={(seo) => { const next: LandingConfig = { ...config }; if (seo) next.seo = seo; else delete next.seo; change(next) }}
            />
          </>
        )}
      </div>

      {askDelete && (
        <ConfirmDialog
          title="Usunąć sekcję?"
          tone="danger"
          confirmLabel="Usuń sekcję"
          onConfirm={() => { change({ ...config, sections: config.sections.filter((s) => s.id !== askDelete) }); setAskDelete(null) }}
          onClose={() => setAskDelete(null)}
        >
          Sekcja zniknie z listy razem z treścią we wszystkich językach (po zapisaniu). Jeśli chcesz ją tylko schować przed gośćmi — użyj ikony oka.
        </ConfirmDialog>
      )}
      {pendingImport && (
        <ConfirmDialog
          title="Zastąpić treść strony wydarzenia?"
          confirmLabel="Wczytaj"
          onConfirm={() => { change(pendingImport.config); setProblems(pendingImport.problems); setPendingImport(null); setOpenId(null) }}
          onClose={() => setPendingImport(null)}
        >
          Źródło: „{pendingImport.source}” — {pendingImport.config.sections.length} sekcji. Wczytana treść ZASTĄPI wszystkie obecne sekcje strony wydarzenia (formularz rejestracji, cennik i zgłoszenia pozostają bez zmian)
          {config.sections.length > 0 ? ` (teraz: ${config.sections.length})` : ''}. Nic nie zostanie zapisane, dopóki nie klikniesz „Zapisz stronę wydarzenia”; włączenie strony pozostaje bez zmian.
          {pendingImport.problems.length > 0 && ` Uwagi: ${pendingImport.problems.join(' ')}`}
        </ConfirmDialog>
      )}
    </div>
  )
}
