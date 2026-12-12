import LeaderDepositFields from './LeaderDepositFields'
import AgeDiscountsEditor, { bracketsFromRows, rowsFromBrackets, type AgeDiscountRow } from './AgeDiscountsEditor'
import DietOptionsSelect from './DietOptionsSelect'
import { priceHint } from './RoomPriceFields'
import OptionalStayFields from './OptionalStayFields'
import DonationToggle from './DonationToggle'
import RegistrationOpensFields from './RegistrationOpensFields'
import { isoToLocalInputs, localInputsToIso, notYetOpen } from '@/lib/registrationOpens'
import { useState, useEffect, type ChangeEvent } from 'react'
import { X, Plus, CheckCircle } from 'lucide-react'
import { cn } from '@/lib/utils'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import {
  createEventSeries,
  configureSeriesPage,
  addRoomType,
  uploadImage,
  updateEventInstance,
  getEventEditConfig,
  listPlaces,
  createPlace,
  createInvitations,
  createConfirmedInvitations,
} from '@/lib/api'
import { describeHousehold, parseHouseholdLines } from '@/lib/households'
import { SUPERTITLE_PRESETS, isPresetSupertitle } from '@/lib/supertitles'
import { DEFAULT_PRICING, wizardPricingCore, slugifyEventName, mergePricingConfig, overlayKnown, WIZARD_MANAGED } from '@icpe/shared'
import { clientStamp, usePanelStale, STALE_SAVE_MESSAGE } from '@/lib/panelVersion'
import PaymentPlanEditor, { EMPTY_PLAN_FORM, planToForm, formToPlan, planFormError, type PaymentPlanForm } from './PaymentPlanEditor'
import type { PricingConfig, AgeBracket } from '@icpe/shared'
import type { EventEditConfig, Place, InvitationItem, Invitee } from '@/lib/api'
import AffiliationSelect from '@/components/admin/events/AffiliationSelect'
import SpecialGuestsEditor, { guestsToSave, guestsMissingBio, guestsHaveContentIn, type GuestRow } from '@/components/admin/events/SpecialGuestsEditor'
import type { AffiliationField } from '@/lib/communities'

/** Parsuje listę zaproszonych: 1 wiersz = „Imię Nazwisko, email, telefon" (telefon opcjonalny). */
function parseInvitees(raw: string): Invitee[] {
  return raw
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line) => {
      const [namePart, emailPart, phonePart] = line.split(',')
      const names = (namePart ?? '').trim().split(/\s+/).filter(Boolean)
      return {
        firstName: names[0] ?? '',
        lastName: names.slice(1).join(' '),
        email: (emailPart ?? '').trim(),
        phone: (phonePart ?? '').trim() || undefined,
      }
    })
    // Wystarczy imię + nazwisko — gość bez maila też ma sens (link przekazujemy
    // ręcznie/WhatsAppem), tak samo jak w panelu edycji eventu.
    .filter((i) => i.firstName && i.lastName)
}

const PUBLIC_BASE = 'https://rejestracja.icpemission.pl'

// ── Types ─────────────────────────────────────────────────────────────────────

type EventType = 'one_time' | 'evergreen' | 'standalone' | 'invite'
type PricingModel = 'os/noc' | 'za pokój' | 'za osobę' | 'dopłata 1-os'
type ColorSwatch = 'blue' | 'amber' | 'green' | 'purple'

interface RoomRow {
  id: string
  name: string
  model: PricingModel
  capacity: string
  price: string
  /** liczba pokoi tego typu — limit w zapisach (puste = bez limitu) */
  quantity: string
  /** ile z nich zablokowanych dla gości specjalnych */
  reserved?: string
  tag?: string
  /** Tłumaczenia nazwy pokoju (en/it); PL = `name`. */
  nameI18n?: Tr
  /** wyższy zadatek typu zakwaterowania (ustawiany w „Edytuj event") — kreator tylko go przenosi */
  depositPct?: number
}

/** Tłumaczenia pola na języki obce: { en?, it? }. Wersja PL siedzi w polu podstawowym. */
type Tr = Record<string, string>
type ContentLang = 'pl' | 'en' | 'it' | 'ko' | 'zh'
/** Języki dodatkowe (PL i EN są zawsze) i flaga w stanie kreatora, która je włącza. */
const OPTIONAL_LANGS = [
  { lang: 'it', flag: 'langIT' },
  { lang: 'ko', flag: 'langKO' },
  { lang: 'zh', flag: 'langZH' },
] as const

/** Wiersz progu wiekowego w formularzu — % zniżki osobno na nocleg i na wydarzenie. */
type AgeBracketRow = AgeDiscountRow

/** Opcje dodatkowe w formularzu */
interface OptionsForm {
  transport: string  // kwota zł
  bedding: string    // kwota zł/os
}

/** Kody rabatowe w formularzu */
interface DiscountRow {
  id: string
  code: string
  pct: string  // procent np. "10" → 0.1
}

interface WizardState {
  eventType: EventType
  // step 1
  name: string
  description: string
  dateStart: string
  dateEnd: string
  // start zapisów (data + godzina, czas lokalny); puste = otwarte od razu
  regOpenDate: string
  regOpenTime: string
  // edycja: start zapisów był w przyszłości (wyczyszczenie pól = otwórz od razu)
  regOpenWasFuture: boolean
  nights: string
  location: string
  capacity: string
  // ukryty event: dostępny tylko przez link /r/<slug>, bez kafelka na stronie głównej
  unlisted: boolean
  payOnline: boolean
  payTransfer: boolean
  payCash: boolean
  /** Zaliczka u lidera wspólnoty (LEADER_DEPOSIT) */
  payLeader: boolean
  /** jej wysokość w % */
  leaderPct: string
  payFree: boolean
  currency: 'PLN' | 'EUR' | 'USD'
  // step 2
  rooms: RoomRow[]
  newRoom: Omit<RoomRow, 'id'>
  // step 3 — cennik
  formationFee: string
  mealsFee: string
  ageBrackets: AgeBracketRow[]
  optionsForm: OptionsForm
  discountRows: DiscountRow[]
  // harmonogram wpłat (zadatek + raty) — ten sam edytor co w „Edytuj event"
  planForm: PaymentPlanForm
  // step 4
  slug: string
  /** admin wpisał własny slug → nie nadpisujemy go slugiem z nazwy */
  slugTouched: boolean
  color: ColorSwatch
  heroImageUrl: string
  titleColor: string
  /** Mały tekst nad nazwą eventu w hero (PL; tłumaczenia w `supertitleI18n`). */
  supertitle: string
  langPL: boolean
  langEN: boolean
  langIT: boolean
  langKO: boolean
  langZH: boolean
  // typ „na zaproszenie" — lista zaproszonych (surowy tekst, 1 osoba/wiersz)
  invitees: string
  // typ „na zaproszenie" — uczestnicy od razu potwierdzeni (rodzina w wierszu, format jak „Wklej listę" w panelu)
  confirmedInvitees: string
  // mail „udział potwierdzony, podaj dietę" do potwierdzonych (domyślnie tak)
  confirmedSendMail: boolean
  // spotkanie bez noclegu (kilka godzin) → pomijamy Pokoje i Cennik, ukrywamy noclegi
  noAccommodation: boolean
  // nocleg opcjonalny (event dzienny z noclegiem dla przyjezdnych) — gość może go pominąć
  optionalStay: boolean
  // opcjonalna darowizna na dofinansowanie pobytu innych (krok „Opcje" w lejku)
  donationEnabled: boolean
  // harmonogram wpłat (edytowany w „Edytuj event") — kreator przenosi go bez zmian
  paymentPlan?: PricingConfig['paymentPlan']
  // poziomy cen z datami (edytowane w „Edytuj event") — kreator przenosi je bez zmian
  priceTiers?: PricingConfig['priceTiers']
  baseTierName?: PricingConfig['baseTierName']
  // tryb edycji: ORYGINALNY cennik i motyw z API (kreator nakłada na nie swoje pola — nie gubi tego, czego nie zna)
  // oraz numer wersji konfiguracji odsyłany przy zapisie
  origPricing?: unknown
  origTheme?: unknown
  configRev?: number
  // posiłki tylko dla nocujących, za osobę za noc (np. kolacja + śniadanie)
  overnightMeals: string
  // program wydarzenia: godzina + punkt
  program: { id: string; time: string; item: string; itemI18n?: Tr }[]
  // gość specjalny + portret (URL)
  /** Goście specjalni — lista (imiona i opis jako mapy {pl,en,it}). */
  guests: GuestRow[]
  // ── Wersje językowe (przełącznik PL / EN / IT w kreatorze) ──
  /** Język, w którym aktualnie edytujemy treści. */
  editLang: ContentLang
  nameI18n: Tr
  descriptionI18n: Tr
  locationI18n: Tr
  supertitleI18n: Tr
  /** Pole przynależności w formularzu zapisu (customFields.affiliationField). */
  affiliationField: AffiliationField | ''
  /** Diety do wyboru w formularzu (customFields.diets) — domyślnie żadna. */
  diets: string[]
}

// ── Color config ──────────────────────────────────────────────────────────────

const COLOR_OPTIONS: { id: ColorSwatch; label: string; hex: string }[] = [
  { id: 'blue', label: 'Niebiesk.', hex: '#1C5D99' },
  { id: 'amber', label: 'Bursztyn', hex: '#C56A3A' },
  { id: 'green', label: 'Leśna', hex: '#3E7D5A' },
  { id: 'purple', label: 'Fiolet', hex: '#7B52A8' },
]

const COLOR_MAP: Record<ColorSwatch, string> = {
  blue: '#1C5D99',
  amber: '#C56A3A',
  green: '#3E7D5A',
  purple: '#7B52A8',
}

const COLOR_DARK_MAP: Record<ColorSwatch, string> = {
  blue: '#164A78',
  amber: '#AD592E',
  green: '#2D5E41',
  purple: '#5E3E81',
}

const STEP_LABELS = ['Typ', 'Szczegóły', 'Pokoje', 'Cennik', 'Strona']
// „Parafia” zastąpiona ustawieniem przynależności (AffiliationSelect) — parafia / wspólnota / brak.
const FIELD_CHECKS = ['Telefon', 'Adres', 'Dieta', 'Dzieci', 'Transport']

// ── Default age brackets from DEFAULT_PRICING ─────────────────────────────────

function defaultAgeBrackets(): AgeBracketRow[] {
  return rowsFromBrackets(DEFAULT_PRICING.childBrackets, 'bracket')
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function mapEventType(t: EventType): 'ONE_TIME' | 'EVERGREEN' | 'STANDALONE' | 'INVITE' {
  if (t === 'evergreen') return 'EVERGREEN'
  if (t === 'standalone') return 'STANDALONE'
  if (t === 'invite') return 'INVITE'
  return 'ONE_TIME'
}

function apiTypeToEventType(t: string): EventType {
  if (t === 'EVERGREEN') return 'evergreen'
  if (t === 'STANDALONE') return 'standalone'
  if (t === 'INVITE') return 'invite'
  return 'one_time'
}

function dateInput(iso?: string): string {
  return iso ? iso.slice(0, 10) : ''
}

function colorFromHex(hex?: string): ColorSwatch {
  const entry = (Object.entries(COLOR_MAP) as [ColorSwatch, string][]).find(
    ([, v]) => v.toLowerCase() === (hex ?? '').toLowerCase(),
  )
  return entry ? entry[0] : 'blue'
}

// ── Wersje językowe ───────────────────────────────────────────────────────────

const LANG_LABEL: Record<ContentLang, string> = { pl: 'PL', en: 'EN', it: 'IT', ko: 'KO', zh: 'ZH' }
const LANG_NAME: Record<ContentLang, string> = { pl: 'polsku', en: 'angielsku', it: 'włosku', ko: 'koreańsku', zh: 'chińsku' }

/** Aktualny język edycji (IT / KO / ZH wraca do PL, gdy ten język został wyłączony). */
function curLang(state: WizardState): ContentLang {
  const opt = OPTIONAL_LANGS.find((o) => o.lang === state.editLang)
  return opt && !state[opt.flag] ? 'pl' : state.editLang
}

/** Usuwa puste wpisy i przycina spacje. */
function cleanTr(m: Tr | undefined): Tr {
  return Object.fromEntries(
    Object.entries(m ?? {}).map(([k, v]) => [k, (v ?? '').trim()]).filter(([, v]) => v),
  )
}

/** PL + tłumaczenia jako mapa {pl, en, it} (puste pomijamy) — format jak w edycji eventu. */
function withPl(pl: string, tr: Tr | undefined): Tr {
  return cleanTr({ ...(tr ?? {}), pl })
}

/** Placeholder w zakładce obcego języka: pokazuje polski oryginał do przetłumaczenia. */
function srcPh(lang: ContentLang, pl: string | undefined, fallback: string): string {
  return lang !== 'pl' && pl?.trim() ? `PL: ${pl.trim()}` : fallback
}

/** Czego brakuje w języku `l` (wypełnione po polsku, puste w `l`). Imiona gości pomijamy — zwykle się nie tłumaczą. */
function missingIn(state: WizardState, l: ContentLang): string[] {
  if (l === 'pl') return []
  const miss = (pl: string, tr: Tr | undefined) => !!pl.trim() && !tr?.[l]?.trim()
  const out: string[] = []
  if (miss(state.name, state.nameI18n)) out.push('nazwa')
  if (miss(state.description, state.descriptionI18n)) out.push('opis')
  const p = state.program.filter((r) => miss(r.item, r.itemI18n)).length
  if (p) out.push(`program (${p})`)
  const gm = guestsMissingBio(state.guests, l)
  if (gm) out.push(`opis gości (${gm})`)
  const rm = state.noAccommodation ? 0 : state.rooms.filter((r) => miss(r.name, r.nameI18n)).length
  if (rm) out.push(`pokoje (${rm})`)
  if (miss(state.supertitle, state.supertitleI18n)) out.push('nadtytuł')
  return out
}

/** Czy w danym języku jest jakakolwiek treść (→ dodajemy go do języków strony). */
function hasContentIn(state: WizardState, l: ContentLang): boolean {
  const has = (tr: Tr | undefined) => !!tr?.[l]?.trim()
  return (
    has(state.nameI18n) || has(state.descriptionI18n) || has(state.locationI18n) ||
    has(state.supertitleI18n) || guestsHaveContentIn(state.guests, l) ||
    state.program.some((r) => has(r.itemI18n)) || state.rooms.some((r) => has(r.nameI18n))
  )
}

/** Pasek „Język treści": PL / EN (zawsze) / IT (po włączeniu) z licznikiem braków. */
function LangTabs({ state, update }: { state: WizardState; update: (p: Partial<WizardState>) => void }) {
  const lang = curLang(state)
  const langs: ContentLang[] = ['pl', 'en', ...OPTIONAL_LANGS.filter((o) => state[o.flag]).map((o) => o.lang)]
  const missingHere = missingIn(state, lang)
  return (
    <div
      className="flex flex-col gap-1.5 rounded-[12px] px-3 py-2 sticky top-2 z-10"
      style={{ background: 'var(--surface)', border: '1px solid var(--border)', boxShadow: '0 2px 12px rgba(0,0,0,0.06)' }}
    >
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-xs font-semibold uppercase tracking-wider mr-1" style={{ color: 'var(--faint)' }}>
          Język treści
        </span>
        {langs.map((l) => {
          const active = lang === l
          const missing = missingIn(state, l)
          return (
            <button
              key={l}
              type="button"
              onClick={() => update({ editLang: l })}
              title={missing.length ? `Brakuje tłumaczeń: ${missing.join(', ')}` : undefined}
              className="flex items-center gap-1.5 text-xs font-semibold rounded-full px-3 py-1.5 transition-colors"
              style={{
                background: active ? 'var(--brand)' : 'transparent',
                color: active ? '#fff' : 'var(--muted)',
                border: `1px solid ${active ? 'var(--brand)' : 'var(--border)'}`,
                cursor: 'pointer',
              }}
            >
              {LANG_LABEL[l]}
              {missing.length > 0 && (
                <span className="rounded-full px-1.5 text-[10px] leading-4" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}>
                  {missing.length}
                </span>
              )}
            </button>
          )
        })}
        {OPTIONAL_LANGS.filter((o) => !state[o.flag]).map((o) => (
          <button
            key={o.lang}
            type="button"
            onClick={() => update({ [o.flag]: true, editLang: o.lang })}
            className="flex items-center gap-1 text-xs font-semibold rounded-full px-3 py-1.5"
            style={{ background: 'transparent', color: 'var(--faint)', border: '1px dashed var(--border)', cursor: 'pointer' }}
          >
            <Plus size={12} /> {LANG_LABEL[o.lang]}
          </button>
        ))}
        <span className="text-xs ml-auto" style={{ color: 'var(--faint)' }}>edytujesz: {LANG_LABEL[lang]}</span>
      </div>
      <p className="text-xs" style={{ color: lang !== 'pl' && missingHere.length ? 'var(--warn)' : 'var(--faint)' }}>
        {lang === 'pl'
          ? 'Wersja podstawowa. Po wpisaniu treści przełącz na EN (i IT / KO / ZH) i wpisz tłumaczenia — goście widzą język wybrany na stronie.'
          : missingHere.length
            ? `Do przetłumaczenia: ${missingHere.join(', ')}. Puste pola goście zobaczą ${lang === 'en' ? 'po polsku' : 'po angielsku (a bez wersji EN — po polsku)'}; oryginał widać w podpowiedzi pola.`
            : `Wszystko przetłumaczone na ${LANG_NAME[lang]}. Pola, których nie wypełnisz (np. imiona), pokażą się jak po polsku.`}
      </p>
    </div>
  )
}

/** Mapuje dane istniejącego eventu (z API) na stan kreatora — tryb edycji. */
function mapEditConfigToState(prev: WizardState, cfg: EventEditConfig, slug: string): WizardState {
  const pc = cfg.pricingConfig
  const rooms: RoomRow[] = (pc?.rooms ?? []).map((r, i) => ({
    // Id typu zostaje takie jak w cenniku — zgłoszenia, limity i poziomy cen wskazują pokoje po id.
    id: String(r.id ?? `edit-room-${i}`),
    name: typeof r.name === 'string' ? r.name : (r.name?.pl ?? Object.values(r.name ?? {})[0] ?? ''),
    // Jednostka ceny (za osobę / za pokój) → wybór w kreatorze (pole „Cena za”).
    model: r.priceUnit === 'room' ? 'za pokój' : 'os/noc',
    capacity: String(r.cap ?? 1),
    price: String(r.perPerson ?? 0),
    quantity: r.stock ? String(r.stock) : '',
    reserved: r.reserved ? String(r.reserved) : '',
    tag: r.tag || '',
    ...(r.depositPct ? { depositPct: r.depositPct } : {}),
  }))
  const ageBrackets: AgeBracketRow[] = rowsFromBrackets(pc?.childBrackets, 'edit-b')
  const pm = cfg.paymentMethods ?? []
  return {
    ...prev,
    eventType: apiTypeToEventType(cfg.type),
    name: cfg.title?.pl ?? '',
    dateStart: dateInput(cfg.startsAt),
    dateEnd: dateInput(cfg.endsAt),
    regOpenDate: notYetOpen(cfg.registrationOpensAt) ? isoToLocalInputs(cfg.registrationOpensAt).date : '',
    regOpenTime: notYetOpen(cfg.registrationOpensAt) ? isoToLocalInputs(cfg.registrationOpensAt).time : '',
    regOpenWasFuture: notYetOpen(cfg.registrationOpensAt),
    nights: String(cfg.nights ?? 1),
    location: cfg.location ?? '',
    capacity: cfg.capacity != null ? String(cfg.capacity) : '',
    unlisted: cfg.unlisted === true,
    payOnline: pm.includes('ONLINE'),
    payTransfer: pm.includes('BANK_TRANSFER'),
    payCash: pm.includes('CASH'),
    payLeader: pm.includes('LEADER_DEPOSIT'),
    leaderPct: String(pc?.leaderDepositPct ?? 50),
    payFree: !!pc?.free,
    currency: (pc?.currency as 'PLN' | 'EUR' | 'USD') ?? 'PLN',
    rooms,
    formationFee: String(pc?.formationFee ?? prev.formationFee),
    mealsFee: String(pc?.mealsFee ?? prev.mealsFee),
    optionalStay: !!pc?.accommodationOptional,
    donationEnabled: !!pc?.donationEnabled,
    paymentPlan: pc?.paymentPlan,
    planForm: planToForm(pc?.paymentPlan),
    priceTiers: pc?.priceTiers,
    baseTierName: pc?.baseTierName,
    origPricing: pc ?? null,
    origTheme: cfg.theme ?? null,
    configRev: cfg.configRev,
    overnightMeals: String(pc?.overnightMealsFee ?? 0),
    diets: Array.isArray(cfg.customFields?.diets) ? cfg.customFields!.diets! : prev.diets,
    ageBrackets: ageBrackets.length > 0 ? ageBrackets : prev.ageBrackets,
    optionsForm: {
      transport: String(pc?.options?.transport ?? prev.optionsForm.transport),
      bedding: String(pc?.options?.bedding ?? prev.optionsForm.bedding),
    },
    discountRows: Object.entries(pc?.discountCodes ?? {}).map(([code, frac], i) => ({
      id: `edit-dc-${i}`,
      code,
      pct: String(Math.round((frac as number) * 100)),
    })),
    slug,
    slugTouched: true,
    color: colorFromHex(cfg.theme?.primaryColor),
    heroImageUrl: cfg.theme?.heroImageUrl ?? '',
    titleColor: cfg.theme?.titleColor ?? '#FFFFFF',
    // Nadtytuł bywa mapą {pl,en,it} (edytor) — kreator jest jednojęzyczny, bierzemy PL.
    supertitle:
      typeof cfg.theme?.supertitle === 'string'
        ? cfg.theme.supertitle
        : (cfg.theme?.supertitle as Record<string, string> | undefined)?.pl ?? '',
    langPL: (cfg.locales ?? ['pl']).includes('pl'),
    langEN: (cfg.locales ?? []).includes('en'),
    langIT: (cfg.locales ?? []).includes('it'),
    langKO: (cfg.locales ?? []).includes('ko'),
    langZH: (cfg.locales ?? []).includes('zh'),
  }
}

function mapPricingModel(m: PricingModel): 'PER_PERSON_PER_NIGHT' | 'PER_ROOM' | 'PER_PERSON' | 'SINGLE_SUPPLEMENT' {
  if (m === 'za pokój') return 'PER_ROOM'
  if (m === 'za osobę') return 'PER_PERSON'
  if (m === 'dopłata 1-os') return 'SINGLE_SUPPLEMENT'
  return 'PER_PERSON_PER_NIGHT'
}

function buildPricingConfig(state: WizardState): PricingConfig {
  const roomDefs = state.rooms.map((r) => ({
    id: r.id,
    // Z tłumaczeniami → mapa {pl, en, it} (jak w edycji); bez — zwykły tekst PL.
    name: Object.keys(cleanTr(r.nameI18n)).length ? withPl(r.name, r.nameI18n) : r.name,
    cap: parseInt(r.capacity) || 1,
    perPerson: parseFloat(r.price) || 0,
    priceUnit: (r.model === 'za pokój' ? 'room' : 'person') as 'room' | 'person',
    model: r.model,
    tag: r.tag,
    // Limit pokoi (puste = bez limitu) + rezerwa dla gości specjalnych.
    ...((parseInt(r.quantity) || 0) > 0 ? { stock: parseInt(r.quantity) } : {}),
    ...((parseInt(r.quantity) || 0) > 0 && (parseInt(r.reserved ?? '') || 0) > 0
      ? { reserved: Math.min(parseInt(r.reserved ?? ''), parseInt(r.quantity)) }
      : {}),
    ...(r.depositPct ? { depositPct: r.depositPct } : {}),
  }))

  // Rdzeń cennika: DOKŁADNIE to, co w formularzu — 0 zostaje zerem, pusta lista pokoi / progów
  // wiekowych / kodów zostaje pusta (bez podstawiania DEFAULT_PRICING). Testy: shared/src/eventWizard.test.ts.
  const core = wizardPricingCore({
    formationFee: state.formationFee,
    mealsFee: state.mealsFee,
    transport: state.optionsForm.transport,
    bedding: state.optionsForm.bedding,
    noAccommodation: state.noAccommodation,
    nights: state.nights,
    rooms: roomDefs as PricingConfig['rooms'],
    // progi posortowane po wieku rosnąco
    childBrackets: bracketsFromRows(state.ageBrackets) as AgeBracket[],
    discountRows: state.discountRows,
  })
  const free = state.payFree || state.eventType === 'invite'
  // Harmonogram wpłat z kroku „Cennik” (bezpłatny event go nie ma).
  const plan = free ? undefined : formToPlan(state.planForm) ?? state.paymentPlan

  return {
    free,
    currency: state.currency,
    formationFee: core.formationFee,
    mealsFee: core.mealsFee,
    nights: core.nights,
    ...(state.payLeader ? { leaderDepositPct: Math.min(100, Math.max(1, parseInt(state.leaderPct) || 50)) } : {}),
    ...(state.optionalStay && !state.noAccommodation ? { accommodationOptional: true } : {}),
    ...(state.donationEnabled ? { donationEnabled: true } : {}),
    ...(plan ? { paymentPlan: plan } : {}),
    ...(state.priceTiers?.length ? { priceTiers: state.priceTiers } : {}),
    ...(state.baseTierName ? { baseTierName: state.baseTierName } : {}),
    ...(state.optionalStay && !state.noAccommodation && parseFloat(state.overnightMeals) > 0 ? { overnightMealsFee: parseFloat(state.overnightMeals) } : {}),
    childBrackets: core.childBrackets,
    rooms: core.rooms,
    options: core.options,
    discountCodes: core.discountCodes,
  }
}

// ── Upload zdjęcia hero (alternatywa do wklejania URL) ────────────────────────

function HeroUpload({ onUploaded }: { onUploaded: (url: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  async function handle(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    setErr(null)
    setBusy(true)
    try {
      const url = await uploadImage(file)
      onUploaded(url)
    } catch {
      setErr('Nie udało się wgrać pliku (maks. 5 MB, tylko obrazki).')
    } finally {
      setBusy(false)
      e.target.value = ''
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
        …lub wgraj zdjęcie z dysku
      </label>
      <label
        className="inline-flex items-center justify-center h-[46px] px-4 text-sm font-semibold rounded-[12px] border cursor-pointer transition-colors"
        style={{ borderColor: 'var(--border)', background: 'var(--surface-2)', color: 'var(--ink)', width: 'fit-content' }}
      >
        {busy ? 'Wgrywanie…' : 'Wybierz plik (maks. 5 MB)'}
        <input type="file" accept="image/*" onChange={handle} disabled={busy} className="hidden" />
      </label>
      {err && <span className="text-xs" style={{ color: 'var(--err)' }}>{err}</span>}
    </div>
  )
}

// ── Live Preview ──────────────────────────────────────────────────────────────

function LivePreview({ state }: { state: WizardState }) {
  const heroColor = COLOR_MAP[state.color]
  const heroDark = COLOR_DARK_MAP[state.color]
  const minPrice = state.rooms.length > 0 ? Math.min(...state.rooms.map((r) => parseFloat(r.price) || 0)) : 0
  const slug = state.slug || 'nowy-event'
  const langs: string[] = [
    state.langPL && 'PL',
    (state.langEN || hasContentIn(state, 'en')) && 'EN',
    ...OPTIONAL_LANGS.map((o) => (state[o.flag] || hasContentIn(state, o.lang)) && LANG_LABEL[o.lang]),
  ].filter(Boolean) as string[]
  // Tytuł w podglądzie — w edytowanym języku (pusty → wersja PL, jak na stronie).
  const lang = curLang(state)
  const previewName = (lang !== 'pl' && state.nameI18n[lang]?.trim()) || state.name

  const heroStyle = state.heroImageUrl
    ? {
        height: 120,
        backgroundImage: `linear-gradient(rgba(0,0,0,.35), rgba(0,0,0,.45)), url(${state.heroImageUrl})`,
        backgroundSize: 'cover' as const,
        backgroundPosition: 'center' as const,
      }
    : {
        height: 120,
        background: `linear-gradient(135deg, ${heroColor} 0%, ${heroDark} 100%)`,
      }

  const titleColorStyle = state.titleColor || '#FFFFFF'

  return (
    <div
      className="sticky top-4 rounded-[20px] border overflow-hidden"
      style={{
        boxShadow: '0 8px 32px rgba(0,0,0,0.14)',
        borderColor: 'var(--border)',
        background: 'var(--surface)',
      }}
    >
      <div
        className="flex flex-col items-start justify-end px-5 pb-4"
        style={heroStyle}
      >
        <p className="font-bold text-base leading-tight" style={{ color: titleColorStyle }}>
          {previewName || 'Nazwa eventu'}
        </p>
        <span
          className="mt-1 inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold"
          style={{ background: 'rgba(255,255,255,0.2)', color: '#fff' }}
        >
          Szkic
        </span>
      </div>

      <div className="p-5 flex flex-col gap-3">
        <div className="flex items-center gap-2 flex-wrap">
          <span
            className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold"
            style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
          >
            {state.eventType === 'evergreen'
              ? 'Cykliczny'
              : state.eventType === 'standalone'
                ? 'Bez noclegu'
                : 'Jednorazowy'}
          </span>
          {langs.map((l) => (
            <span
              key={l}
              className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold"
              style={{ background: 'var(--surface-3)', color: 'var(--muted)' }}
            >
              {l}
            </span>
          ))}
        </div>

        {minPrice > 0 && (
          <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
            cena od {minPrice} zł
          </p>
        )}

        <p className="text-xs" style={{ color: 'var(--faint)', fontFamily: 'monospace' }}>
          rejestracja.icpemission.pl/r/{slug}
        </p>

        {state.dateStart && (
          <p className="text-xs" style={{ color: 'var(--muted)' }}>
            {new Date(state.dateStart).toLocaleDateString('pl-PL', { day: 'numeric', month: 'long', year: 'numeric' })}
          </p>
        )}
      </div>
    </div>
  )
}

// ── Steps ─────────────────────────────────────────────────────────────────────

function Step0Type({ state, update }: { state: WizardState; update: (p: Partial<WizardState>) => void }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm font-medium" style={{ color: 'var(--muted)' }}>
        Wybierz rodzaj eventu
      </p>
      <div className="grid grid-cols-3 gap-4">
        {(
          [
            { id: 'one_time', label: 'Event jednorazowy', desc: 'Konkretna data, jedna edycja' },
            { id: 'evergreen', label: 'Event cykliczny (evergreen)', desc: 'Na razie działa jak jednorazowy — harmonogram powtórzeń nie jest jeszcze wdrożony' },
            { id: 'standalone', label: 'Standalone (bez noclegu)', desc: 'Bezpłatne, proste RSVP „Będę / Nie będę"' },
            { id: 'invite', label: 'Na zaproszenie', desc: 'Imienne zaproszenia z unikalnym linkiem; potwierdzenie udziału' },
          ] as const
        ).map((opt) => (
          <button
            key={opt.id}
            onClick={() => update({ eventType: opt.id })}
            className={cn(
              'flex flex-col gap-1.5 p-5 rounded-[15px] border-2 text-left transition-all duration-150',
              state.eventType === opt.id
                ? 'border-[var(--brand)] bg-[var(--brand-soft)]'
                : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand)]',
            )}
          >
            <p
              className="font-bold text-sm"
              style={{ color: state.eventType === opt.id ? 'var(--brand)' : 'var(--ink)' }}
            >
              {opt.label}
            </p>
            <p className="text-xs" style={{ color: 'var(--muted)' }}>
              {opt.desc}
            </p>
          </button>
        ))}
      </div>

      {state.eventType === 'invite' && (
        <div
          className="mt-2 p-4 rounded-[12px] border flex flex-col gap-2"
          style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}
        >
          <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>Zaproszeni goście</p>
          <p className="text-xs" style={{ color: 'var(--muted)' }}>
            Jedna osoba na wiersz: <b>Imię Nazwisko, email, telefon</b> (telefon opcjonalny — pozwala wysłać
            zaproszenie przez WhatsApp). Po zapisaniu eventu każdy dostanie mailem swój unikalny link do
            potwierdzenia; listę gości edytujesz później w „Edytuj event".
          </p>
          <textarea
            value={state.invitees}
            onChange={(e) => update({ invitees: e.target.value })}
            rows={6}
            placeholder={'Jan Kowalski, jan@example.com, +48600100200\nAnna Nowak, anna@example.com'}
            className="w-full rounded-[12px] px-3 py-[11px] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--ring)]"
            style={{ border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)', resize: 'vertical' }}
          />

          <p className="text-sm font-semibold mt-2" style={{ color: 'var(--ink)' }}>Uczestnicy od razu potwierdzeni (bez zaproszenia)</p>
          <p className="text-xs" style={{ color: 'var(--muted)' }}>
            Np. organizatorzy, prowadzący, rodziny, które już potwierdziły. Jedna rodzina w wierszu:{' '}
            <b>Imię Nazwisko, e-mail, telefon, małżonek, dzieci</b> — puste kolumny wolno pominąć, dzieci rozdziel średnikiem
            (imię opcjonalne, liczba = wiek). Od razu liczą się do posiłków.
          </p>
          <textarea
            value={state.confirmedInvitees}
            onChange={(e) => update({ confirmedInvitees: e.target.value })}
            rows={4}
            placeholder={'Jan Kowalski, jan@example.com, +48600100200, Anna Kowalska, Ola 7; Staś 4\nEwa Nowak, ewa@example.com'}
            className="w-full rounded-[12px] px-3 py-[11px] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--ring)]"
            style={{ border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)', resize: 'vertical' }}
          />
          {state.confirmedInvitees.trim() && (
            <ul className="flex flex-col gap-0.5">
              {parseHouseholdLines(state.confirmedInvitees).map((p) => (
                <li key={p.line} className="text-[11px]" style={{ color: p.error ? 'var(--err)' : 'var(--muted)' }}>
                  {p.line}. {p.error ? `${p.raw} — ${p.error} (wiersz zostanie pominięty)` : describeHousehold(p.household)}
                </li>
              ))}
            </ul>
          )}
          <label className="flex items-center gap-2 text-xs" style={{ color: 'var(--ink)' }}>
            <input
              type="checkbox"
              checked={state.confirmedSendMail}
              onChange={(e) => update({ confirmedSendMail: e.target.checked })}
            />
            Wyślij potwierdzonym mail „udział potwierdzony” z prośbą o dietę
          </label>
        </div>
      )}

      {state.eventType === 'evergreen' && (
        <div
          className="mt-2 p-4 rounded-[12px] border flex flex-col gap-2"
          style={{ borderColor: 'var(--warn)', background: 'var(--warn-soft)' }}
        >
          <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
            Cykliczność nie jest jeszcze wdrożona
          </p>
          {/* Bez pól harmonogramu: system niczego takiego nie zapisuje (makieta usunięta, żeby nie udawała funkcji). */}
          <p className="text-xs" style={{ color: 'var(--ink)' }}>
            Ten typ działa dziś tak samo jak „Event jednorazowy”: powstanie jeden termin, kolejne nie utworzą się same,
            a zapisy nie przełączą się na następny termin. Różni się tylko etykietą „cykliczny” na liście eventów.
            Dla powtarzającego się wydarzenia utwórz na razie osobny event na każdy termin. Szczegóły: „Pomoc” ▸ „Eventy” ▸
            „Event cykliczny (evergreen) — stan obecny”.
          </p>
        </div>
      )}
    </div>
  )
}

function Step1Details({ state, update }: { state: WizardState; update: (p: Partial<WizardState>) => void }) {
  const [places, setPlaces] = useState<Place[]>([])
  useEffect(() => {
    listPlaces().then(setPlaces).catch(() => {})
  }, [])
  async function handleSavePlace() {
    const v = state.location.trim()
    if (!v) return
    try {
      const p = await createPlace(v)
      setPlaces((prev) =>
        prev.some((x) => x.id === p.id) ? prev : [...prev, p].sort((a, b) => a.label.localeCompare(b.label)),
      )
    } catch {
      /* ignoruj błąd zapisu miejsca */
    }
  }

  const addProgramRow = () =>
    update({ program: [...state.program, { id: `pg-${Date.now()}`, time: '', item: '' }] })
  const updateProgramRow = (id: string, patch: Partial<{ time: string; item: string; itemI18n: Tr }>) =>
    update({ program: state.program.map((r) => (r.id === id ? { ...r, ...patch } : r)) })
  const removeProgramRow = (id: string) => update({ program: state.program.filter((r) => r.id !== id) })

  // ── Język treści: PL pisze do pól podstawowych, EN/IT do map tłumaczeń ──
  const lang = curLang(state)
  const isPl = lang === 'pl'
  const sfx = ` — ${LANG_LABEL[lang]}`
  type PlKey = 'name' | 'description' | 'location'
  type TrKey = 'nameI18n' | 'descriptionI18n' | 'locationI18n'
  const tf = (plKey: PlKey, trKey: TrKey, fallback: string) => ({
    value: isPl ? state[plKey] : state[trKey][lang] ?? '',
    onChange: (e: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      update(
        isPl
          ? ({ [plKey]: e.target.value } as Partial<WizardState>)
          : ({ [trKey]: { ...state[trKey], [lang]: e.target.value } } as Partial<WizardState>),
      ),
    placeholder: srcPh(lang, state[plKey], fallback),
  })
  const setProgramItem = (row: WizardState['program'][number], v: string) =>
    isPl
      ? updateProgramRow(row.id, { item: v })
      : updateProgramRow(row.id, { itemI18n: { ...(row.itemI18n ?? {}), [lang]: v } })

  return (
    <div className="flex flex-col gap-4">
      <LangTabs state={state} update={update} />
      <Input
        label={`Nazwa eventu${sfx}`}
        {...tf('name', 'nameI18n', 'np. Dzień Formacji 2026')}
      />
      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium" style={{ color: 'var(--ink)' }}>Opis (na stronie zapisów){sfx}</label>
        <textarea
          {...tf('description', 'descriptionI18n', 'Krótki opis wydarzenia — zaproszenie, program, miejsce…')}
          rows={4}
          className="w-full rounded-[12px] px-3 py-[11px] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--ring)]"
          style={{ border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--ink)', resize: 'vertical' }}
        />
      </div>
      <div className="grid grid-cols-2 gap-4">
        <Input
          label="Data rozpoczęcia"
          type="date"
          value={state.dateStart}
          onChange={(e) => {
            const newStart = e.target.value
            const patch: Partial<WizardState> = { dateStart: newStart }
            // If dateEnd is empty or earlier than new start, set it to start
            if (newStart && (!state.dateEnd || state.dateEnd < newStart)) {
              patch.dateEnd = newStart
            }
            update(patch)
          }}
        />
        <Input
          label="Data zakończenia"
          type="date"
          value={state.dateEnd}
          min={state.dateStart || undefined}
          onChange={(e) => update({ dateEnd: e.target.value })}
        />
      </div>
      <RegistrationOpensFields
        date={state.regOpenDate}
        time={state.regOpenTime}
        onDate={(v) => update({ regOpenDate: v })}
        onTime={(v) => update({ regOpenTime: v })}
      />
      <div className="flex flex-col gap-2">
        <label className="flex items-center gap-2 text-sm font-medium" style={{ color: 'var(--ink)' }}>
          <input
            type="checkbox"
            checked={state.noAccommodation}
            onChange={(e) => update({ noAccommodation: e.target.checked })}
            className="accent-[var(--brand)] w-4 h-4"
          />
          Bez noclegu (spotkanie kilkugodzinne — pomija krok Pokoje; opłaty ustawisz w kroku Cennik)
        </label>
        {!state.noAccommodation && (
          <Input
            label="Liczba nocy"
            type="number"
            min={0}
            value={state.nights}
            onChange={(e) => update({ nights: e.target.value })}
            placeholder="1"
          />
        )}
        {!state.noAccommodation && (
          <OptionalStayFields
            optional={state.optionalStay}
            onOptional={(v) => update({ optionalStay: v })}
            overnightMeals={state.overnightMeals}
            onOvernightMeals={(v) => update({ overnightMeals: v })}
            nights={parseInt(state.nights) || 0}
            hasRooms
          />
        )}
        {!state.payFree && <DonationToggle enabled={state.donationEnabled} onChange={(v) => update({ donationEnabled: v })} />}
      </div>
      <Input
        label={`Miejsce${sfx}`}
        {...tf('location', 'locationI18n', isPl ? 'Centrum Formacyjne, ul. ...' : 'np. Formation Centre, ul. …, city')}
      />
      {!isPl && (
        <p className="text-xs -mt-2" style={{ color: 'var(--faint)' }}>
          Puste = goście zobaczą adres po polsku. Kalendarz (.ics) i maile używają wersji PL.
        </p>
      )}
      {isPl && <div className="flex items-center gap-2 flex-wrap -mt-2">
        {places.length > 0 && (
          <select
            value=""
            onChange={(e) => { if (e.target.value) update({ location: e.target.value }) }}
            className="rounded-[12px] px-3 py-2 text-sm"
            style={{ border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--ink)', maxWidth: 320 }}
          >
            <option value="">— wybierz zapisane miejsce —</option>
            {places.map((p) => (
              <option key={p.id} value={p.label}>{p.label}</option>
            ))}
          </select>
        )}
        <Button size="sm" variant="outline" onClick={() => { void handleSavePlace() }} disabled={!state.location.trim()}>
          Zapisz to miejsce
        </Button>
      </div>}
      <Input
        label="Pojemność (max osób)"
        type="number"
        value={state.capacity}
        onChange={(e) => update({ capacity: e.target.value })}
        placeholder="80"
      />
      <div className="flex flex-col gap-1">
        <label className="flex items-center gap-2 text-sm font-medium" style={{ color: 'var(--ink)' }}>
          <input
            type="checkbox"
            checked={state.unlisted}
            onChange={(e) => update({ unlisted: e.target.checked })}
            className="accent-[var(--brand)] w-4 h-4"
          />
          Ukryty event (dostępny tylko przez link, niewidoczny na stronie głównej)
        </label>
        <p className="text-xs" style={{ color: 'var(--faint)' }}>
          Np. event testowy. Zapisy i płatności działają normalnie pod linkiem /r/…, ale eventu nie ma na publicznych listach.
        </p>
      </div>

      {/* Program wydarzenia */}
      <div className="flex flex-col gap-2">
        <label className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
          Program (godzina + punkt){isPl ? '' : ` — treść: ${LANG_LABEL[lang]}`}
        </label>
        {state.program.map((row) => (
          <div key={row.id} className="flex items-center gap-2">
            <input
              value={row.time}
              onChange={(e) => updateProgramRow(row.id, { time: e.target.value })}
              placeholder="18:00"
              className="rounded-[10px] px-3 py-2 text-sm"
              style={{ border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--ink)', width: 90 }}
            />
            <input
              value={isPl ? row.item : row.itemI18n?.[lang] ?? ''}
              onChange={(e) => setProgramItem(row, e.target.value)}
              placeholder={srcPh(lang, row.item, 'Punkt programu')}
              className="flex-1 rounded-[10px] px-3 py-2 text-sm"
              style={{ border: '1px solid var(--border)', background: 'var(--surface-2)', color: 'var(--ink)' }}
            />
            <button onClick={() => removeProgramRow(row.id)} className="p-2 rounded-[8px]" style={{ color: 'var(--err)', background: 'none', border: 'none', cursor: 'pointer' }}>
              <X size={15} />
            </button>
          </div>
        ))}
        <Button size="sm" variant="outline" onClick={addProgramRow}>
          <Plus size={14} /> Dodaj punkt programu
        </Button>
        {!isPl && state.program.length > 0 && (
          <p className="text-xs" style={{ color: 'var(--faint)' }}>
            Godzina jest wspólna dla wszystkich języków; tłumaczysz tylko opis punktu.
          </p>
        )}
      </div>

      {/* Goście specjalni — lista */}
      <div className="flex flex-col gap-2">
        <label className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
          Goście specjalni (opcjonalnie){sfx}
        </label>
        <SpecialGuestsEditor rows={state.guests} onChange={(guests) => update({ guests })} lang={lang} />
      </div>

      <div>
        <p className="text-sm font-medium mb-2" style={{ color: 'var(--ink)' }}>
          Metody płatności
        </p>
        <label className="flex items-center gap-2 cursor-pointer select-none text-sm font-medium mb-2" style={{ color: 'var(--ink)' }}>
          <input
            type="checkbox"
            checked={state.payFree}
            onChange={(e) => update({ payFree: e.target.checked })}
            className="accent-[var(--brand)] w-4 h-4"
          />
          Bezpłatne — bez opłat (ukrywa ceny, pomija płatność)
        </label>
        {!state.payFree && (
        <div className="flex gap-3 flex-wrap">
          {(
            [
              { key: 'payOnline', label: 'Płatność online — BLIK · szybki przelew (Tpay) i karta (Stripe)' },
              { key: 'payTransfer', label: 'Przelew bankowy' },
              { key: 'payCash', label: 'Gotówka (na miejscu)' },
            ] as const
          ).map((opt) => (
            <label
              key={opt.key}
              className="flex items-center gap-2 cursor-pointer select-none text-sm"
              style={{ color: 'var(--ink)' }}
            >
              <input
                type="checkbox"
                checked={state[opt.key]}
                onChange={(e) => update({ [opt.key]: e.target.checked })}
                className="accent-[var(--brand)] w-4 h-4"
              />
              {opt.label}
            </label>
          ))}
        </div>
        )}
        {!state.payFree && (
          <LeaderDepositFields
            enabled={state.payLeader}
            onEnabled={(v) => update({ payLeader: v })}
            pct={state.leaderPct}
            onPct={(v) => update({ leaderPct: v })}
            communityField={state.affiliationField === 'community'}
          />
        )}
      </div>
    </div>
  )
}

function Step2Rooms({ state, update }: { state: WizardState; update: (p: Partial<WizardState>) => void }) {
  function addRoom() {
    if (!state.newRoom.name) return
    const room: RoomRow = { ...state.newRoom, id: Date.now().toString() }
    update({ rooms: [...state.rooms, room], newRoom: { name: '', model: 'os/noc', capacity: '', price: '', quantity: '', reserved: '', tag: '' } })
  }

  function removeRoom(id: string) {
    update({ rooms: state.rooms.filter((r) => r.id !== id) })
  }

  const totalBeds = state.rooms.reduce((sum, r) => sum + (parseInt(r.capacity) || 0) * (parseInt(r.quantity) || 0), 0)

  return (
    <div className="flex flex-col gap-4">
      <div
        className="p-4 rounded-[12px] border flex flex-col gap-3"
        style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}
      >
        <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
          Dodaj typ pokoju
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Input
            label="Nazwa"
            value={state.newRoom.name}
            onChange={(e) => update({ newRoom: { ...state.newRoom, name: e.target.value } })}
            placeholder="np. Pokój 2-osobowy"
          />
          <div className="flex flex-col gap-1.5">
            <label className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
              Cena za
            </label>
            <select
              value={state.newRoom.model}
              onChange={(e) => update({ newRoom: { ...state.newRoom, model: e.target.value as PricingModel } })}
              className="rounded-[12px] border px-3 py-[13px] text-sm"
              style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)' }}
            >
              <option value="os/noc">za osobę / noc</option>
              <option value="za pokój">za pokój / noc</option>
            </select>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Input
            label="Pojemność"
            type="number"
            value={state.newRoom.capacity}
            onChange={(e) => update({ newRoom: { ...state.newRoom, capacity: e.target.value } })}
            placeholder="2"
          />
          <Input
            label={state.newRoom.model === 'za pokój' ? 'Cena za pokój / noc' : 'Cena za osobę / noc'}
            type="number"
            value={state.newRoom.price}
            onChange={(e) => update({ newRoom: { ...state.newRoom, price: e.target.value } })}
            placeholder="80"
          />
          <Input
            label="Liczba pokoi"
            type="number"
            value={state.newRoom.quantity}
            onChange={(e) => update({ newRoom: { ...state.newRoom, quantity: e.target.value } })}
            placeholder="bez limitu"
          />
        </div>
        <Input
          label="W tym zablokowane dla gości specjalnych (opcjonalnie)"
          type="number"
          value={state.newRoom.reserved ?? ''}
          onChange={(e) => update({ newRoom: { ...state.newRoom, reserved: e.target.value } })}
          placeholder="0"
        />
        <p className="text-xs -mt-1" style={{ color: 'var(--faint)' }}>
          Liczba pokoi = limit w zapisach (puste = bez limitu). Pokoje dla gości specjalnych nie są dostępne w zapisie publicznym — przydzielasz je w panelu („Edytuj zgłoszenie” → „Pokoje z rezerwy”).
        </p>
        <Input
          label="Tag (opcjonalny)"
          value={state.newRoom.tag ?? ''}
          onChange={(e) => update({ newRoom: { ...state.newRoom, tag: e.target.value } })}
          placeholder="np. Najpopularniejsze"
        />
        {priceHint(state.newRoom.price, state.newRoom.capacity, state.newRoom.model === 'za pokój' ? 'room' : 'person', state.currency === 'PLN' ? 'zł' : state.currency) && (
          <p className="text-xs -mt-1" style={{ color: 'var(--muted)' }}>
            {priceHint(state.newRoom.price, state.newRoom.capacity, state.newRoom.model === 'za pokój' ? 'room' : 'person', state.currency === 'PLN' ? 'zł' : state.currency)}
          </p>
        )}
        <Button size="sm" onClick={addRoom} className="self-start gap-1.5">
          <Plus size={14} />
          Dodaj
        </Button>
      </div>

      {state.rooms.length > 0 && <LangTabs state={state} update={update} />}
      {state.rooms.length > 0 && curLang(state) !== 'pl' && (
        <p className="text-xs -mt-2" style={{ color: 'var(--faint)' }}>
          Nowe pokoje dodajesz po polsku (formularz wyżej); w tabeli wpisujesz nazwy w języku {LANG_LABEL[curLang(state)]}.
        </p>
      )}
      {state.rooms.length > 0 && (
        <div className="overflow-x-auto rounded-[12px] border" style={{ borderColor: 'var(--border)' }}>
          <table className="w-full text-sm" style={{ borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: 'var(--surface-2)', borderBottom: '1px solid var(--border)' }}>
                {['Nazwa', 'Model', 'Poj.', 'Cena', 'Szt. (rez.)', ''].map((h) => (
                  <th key={h} className="px-3 py-2 text-left text-xs font-semibold" style={{ color: 'var(--faint)' }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {state.rooms.map((r, i) => (
                <tr
                  key={r.id}
                  style={{ borderBottom: i < state.rooms.length - 1 ? '1px solid var(--border-2)' : undefined }}
                >
                  <td className="px-3 py-2" style={{ color: 'var(--ink)' }}>
                    {curLang(state) === 'pl' ? (
                      r.name
                    ) : (
                      <input
                        value={r.nameI18n?.[curLang(state)] ?? ''}
                        onChange={(e) => {
                          const l = curLang(state)
                          update({
                            rooms: state.rooms.map((x) =>
                              x.id === r.id ? { ...x, nameI18n: { ...(x.nameI18n ?? {}), [l]: e.target.value } } : x,
                            ),
                          })
                        }}
                        placeholder={`PL: ${r.name}`}
                        className="w-full rounded-[8px] px-2 py-1 text-sm"
                        style={{ border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--ink)', minWidth: 160 }}
                      />
                    )}
                  </td>
                  <td className="px-3 py-2 text-xs" style={{ color: 'var(--muted)' }}>{r.model === 'za pokój' ? 'za pokój / noc' : 'za osobę / noc'}</td>
                  <td className="px-3 py-2" style={{ color: 'var(--ink)' }}>{r.capacity}</td>
                  <td className="px-3 py-2" style={{ color: 'var(--ink)' }}>{r.price} zł</td>
                  <td className="px-3 py-2" style={{ color: 'var(--ink)' }}>
                    {r.quantity || '∞'}{(parseInt(r.reserved ?? '') || 0) > 0 ? ` (${r.reserved})` : ''}
                  </td>
                  <td className="px-3 py-2">
                    <button onClick={() => removeRoom(r.id)} className="p-1 hover:text-[var(--err)] transition-colors">
                      <X size={14} style={{ color: 'var(--faint)' }} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="text-sm" style={{ color: 'var(--muted)' }}>
        Łącznie miejsc noclegowych:{' '}
        <span className="font-bold" style={{ color: 'var(--ink)' }}>{totalBeds}</span>
      </p>
    </div>
  )
}

// ── Step3Pricing — edytowalny cennik ─────────────────────────────────────────

function Step3Pricing({ state, update }: { state: WizardState; update: (p: Partial<WizardState>) => void }) {

  function addDiscountRow() {
    update({
      discountRows: [...state.discountRows, { id: `dc-${Date.now()}`, code: '', pct: '10' }],
    })
  }

  function removeDiscountRow(id: string) {
    update({ discountRows: state.discountRows.filter((r) => r.id !== id) })
  }

  function updateDiscountRow(id: string, patch: { code?: string; pct?: string }) {
    update({
      discountRows: state.discountRows.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    })
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Waluta */}
      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium" style={{ color: 'var(--ink)' }}>Waluta (kwoty wpisujesz w tej walucie)</label>
        <select
          value={state.currency}
          onChange={(e) => update({ currency: e.target.value as 'PLN' | 'EUR' | 'USD' })}
          className="rounded-[12px] border px-3 py-2 text-sm"
          style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)', maxWidth: 200 }}
        >
          <option value="PLN">PLN (zł)</option>
          <option value="EUR">EUR (€)</option>
          <option value="USD">USD ($)</option>
        </select>
      </div>

      {/* Opłaty bazowe */}
      <div className="flex flex-col gap-3">
        <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
          Opłaty bazowe
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Input
            label="Opłata formacyjna (zł/os)"
            type="number"
            min={0}
            value={state.formationFee}
            onChange={(e) => update({ formationFee: e.target.value })}
            placeholder="0"
          />
          <Input
            label="Wyżywienie (zł/os, cały pobyt)"
            type="number"
            min={0}
            value={state.mealsFee}
            onChange={(e) => update({ mealsFee: e.target.value })}
            placeholder="0"
          />
        </div>
        <p className="text-xs" style={{ color: 'var(--muted)' }}>
          Puste pole = 0 zł. Zapisuje się dokładnie to, co wpiszesz.
          {state.noAccommodation
            ? ' Event bez noclegu: uczestnik płaci opłatę formacyjną i wyżywienie.'
            : ' Nocleg konfigurowany jest per typ pokoju (krok Pokoje). Cena nocna × liczba nocy × mnożnik wiekowy.'}
        </p>
      </div>

      {/* Progi wiekowe */}
      <div className="flex flex-col gap-3">
        <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
          Zniżki wiekowe (dzieci)
        </p>
        <AgeDiscountsEditor rows={state.ageBrackets} onChange={(rows) => update({ ageBrackets: rows })} />
      </div>

      {/* Opcje dodatkowe */}
      <div className="flex flex-col gap-3">
        <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
          Opcje dodatkowe
        </p>
        <div className="grid grid-cols-2 gap-3">
          <Input
            label="Transport (zł / zgłoszenie)"
            type="number"
            min={0}
            value={state.optionsForm.transport}
            onChange={(e) => update({ optionsForm: { ...state.optionsForm, transport: e.target.value } })}
            placeholder="0"
          />
          <Input
            label="Pościel (zł / osoba)"
            type="number"
            min={0}
            value={state.optionsForm.bedding}
            onChange={(e) => update({ optionsForm: { ...state.optionsForm, bedding: e.target.value } })}
            placeholder="0"
          />
        </div>
      </div>

      {/* Kody rabatowe */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
            Kody rabatowe
          </p>
          <Button size="sm" variant="outline" onClick={addDiscountRow} className="gap-1.5">
            <Plus size={13} />
            Dodaj kod
          </Button>
        </div>
        {state.discountRows.length > 0 ? (
          <div
            className="rounded-[12px] border overflow-hidden"
            style={{ borderColor: 'var(--border)' }}
          >
            <table className="w-full text-sm" style={{ borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: 'var(--surface-2)', borderBottom: '1px solid var(--border)' }}>
                  <th className="px-4 py-2 text-left text-xs font-semibold" style={{ color: 'var(--faint)' }}>
                    Kod
                  </th>
                  <th className="px-4 py-2 text-left text-xs font-semibold" style={{ color: 'var(--faint)' }}>
                    Rabat (%)
                  </th>
                  <th className="px-4 py-2 w-10" />
                </tr>
              </thead>
              <tbody>
                {state.discountRows.map((row, i) => (
                  <tr
                    key={row.id}
                    style={{ borderBottom: i < state.discountRows.length - 1 ? '1px solid var(--border-2)' : undefined }}
                  >
                    <td className="px-3 py-2">
                      <input
                        type="text"
                        value={row.code}
                        onChange={(e) => updateDiscountRow(row.id, { code: e.target.value.toUpperCase() })}
                        className="w-28 rounded-[8px] border px-2 py-1 text-sm font-mono uppercase"
                        style={{ borderColor: 'var(--border)', background: 'var(--surface-2)', color: 'var(--ink)' }}
                        placeholder="ICPE10"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={row.pct}
                        onChange={(e) => updateDiscountRow(row.id, { pct: e.target.value })}
                        className="w-20 rounded-[8px] border px-2 py-1 text-sm"
                        style={{ borderColor: 'var(--border)', background: 'var(--surface-2)', color: 'var(--ink)' }}
                        placeholder="10"
                      />
                    </td>
                    <td className="px-3 py-2">
                      <button
                        onClick={() => removeDiscountRow(row.id)}
                        className="p-1 hover:text-[var(--err)] transition-colors"
                      >
                        <X size={14} style={{ color: 'var(--faint)' }} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs" style={{ color: 'var(--muted)' }}>
            Brak kodów rabatowych. Kliknij „Dodaj kod", by dodać.
          </p>
        )}
      </div>

      {/* Harmonogram wpłat (zadatek + raty) — ten sam edytor co w „Edytuj event" */}
      {!state.payFree && state.eventType !== 'invite' && (
        <PaymentPlanEditor
          form={state.planForm}
          onChange={(planForm) => update({ planForm })}
          rooms={(state.noAccommodation ? [] : state.rooms).map((r) => ({ key: r.id, name: r.name, depositPct: r.depositPct ? String(r.depositPct) : '' }))}
          onRoomDeposit={(key, pct) => {
            const n = Math.min(100, Math.max(0, parseFloat(pct.replace(',', '.')) || 0))
            update({ rooms: state.rooms.map((r) => (r.id === key ? { ...r, depositPct: n > 0 ? n : undefined } : r)) })
          }}
        />
      )}
    </div>
  )
}

function Step4Page({ state, update }: { state: WizardState; update: (p: Partial<WizardState>) => void }) {
  // Wybrana opcja „Inny…" — trzyma otwarte pole tekstowe, dopóki jest puste.
  const [superCustom, setSuperCustom] = useState(false)
  const lang = curLang(state)
  return (
    <div className="flex flex-col gap-5">
      {/* Ostatni krok: pasek pokazuje też braki tłumaczeń z poprzednich kroków. */}
      <LangTabs state={state} update={update} />
      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
          Adres strony
        </label>
        <div className="flex items-center gap-0">
          <span
            className="flex items-center px-3 h-[46px] rounded-l-[12px] border border-r-0 text-sm"
            style={{ background: 'var(--surface-3)', color: 'var(--faint)', borderColor: 'var(--border)' }}
          >
            /r/
          </span>
          <input
            value={state.slug}
            onChange={(e) => update({ slug: e.target.value, slugTouched: e.target.value.trim() !== '' })}
            className="flex-1 h-[46px] px-3 text-sm rounded-r-[12px] border"
            style={{
              borderColor: 'var(--border)',
              background: 'var(--surface)',
              color: 'var(--ink)',
              outline: 'none',
            }}
            placeholder="nowy-event"
          />
        </div>
        <p className="text-xs" style={{ color: 'var(--faint)' }}>
          {state.slugTouched
            ? 'Własny adres. Wyczyść pole, żeby znów tworzył się z nazwy eventu.'
            : 'Tworzy się z nazwy eventu (PL). Możesz wpisać własny.'}
        </p>
      </div>

      <div>
        <p className="text-sm font-semibold mb-2" style={{ color: 'var(--ink)' }}>
          Kolor strony
        </p>
        <div className="flex gap-3">
          {COLOR_OPTIONS.map((c) => (
            <button
              key={c.id}
              onClick={() => update({ color: c.id })}
              className="flex flex-col items-center gap-1.5"
            >
              <div
                className="rounded-full border-[3px] transition-all"
                style={{
                  width: 32,
                  height: 32,
                  background: c.hex,
                  borderColor: state.color === c.id ? c.hex : 'transparent',
                  boxShadow: state.color === c.id ? `0 0 0 2px ${c.hex}40` : undefined,
                }}
              />
              <span className="text-xs" style={{ color: 'var(--faint)' }}>{c.label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
          Nadtytuł (mały tekst nad nazwą eventu) — {LANG_LABEL[lang]}
        </label>
        {lang !== 'pl' ? (
          // Gotowe nadtytuły są po polsku — w innych językach wpisujemy tłumaczenie wprost.
          <input
            value={state.supertitleI18n[lang] ?? ''}
            onChange={(e) => update({ supertitleI18n: { ...state.supertitleI18n, [lang]: e.target.value } })}
            placeholder={srcPh(lang, state.supertitle, 'np. Community celebration')}
            className="w-full h-[46px] px-3 text-sm rounded-[12px] border"
            style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)', outline: 'none' }}
          />
        ) : (<>
        <select
          value={
            isPresetSupertitle(state.supertitle) ? state.supertitle : state.supertitle ? '__custom' : ''
          }
          onChange={(e) => {
            const v = e.target.value
            update({ supertitle: v === '__custom' ? '' : v })
            setSuperCustom(v === '__custom')
          }}
          className="w-full h-[46px] px-3 text-sm rounded-[12px] border"
          style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)', outline: 'none' }}
        >
          <option value="">— brak (bez nadtytułu) —</option>
          {SUPERTITLE_PRESETS.map((s) => (
            <option key={s} value={s}>{s}</option>
          ))}
          <option value="__custom">Inny — wpisz własny…</option>
        </select>
        {(superCustom || (state.supertitle && !isPresetSupertitle(state.supertitle))) && (
          <input
            value={state.supertitle}
            onChange={(e) => update({ supertitle: e.target.value })}
            placeholder="np. Świętowanie daru wspólnoty"
            className="w-full h-[46px] px-3 text-sm rounded-[12px] border"
            style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)', outline: 'none' }}
          />
        )}
        </>)}
      </div>

      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
          URL zdjęcia tła hero
        </label>
        <input
          type="url"
          value={state.heroImageUrl}
          onChange={(e) => update({ heroImageUrl: e.target.value })}
          className="w-full h-[46px] px-3 text-sm rounded-[12px] border"
          style={{
            borderColor: 'var(--border)',
            background: 'var(--surface)',
            color: 'var(--ink)',
            outline: 'none',
          }}
          placeholder="https://... (wklej URL zdjęcia, np. wgranego na serwer)"
        />
      </div>

      <HeroUpload onUploaded={(url) => update({ heroImageUrl: url })} />

      <div className="flex flex-col gap-1.5">
        <label className="text-sm font-medium" style={{ color: 'var(--ink)' }}>
          Kolor tytułu
        </label>
        <div className="flex items-center gap-3">
          <input
            type="color"
            value={state.titleColor || '#FFFFFF'}
            onChange={(e) => update({ titleColor: e.target.value })}
            className="rounded-[8px] border cursor-pointer"
            style={{
              width: 46,
              height: 46,
              padding: 4,
              borderColor: 'var(--border)',
              background: 'var(--surface)',
            }}
          />
          <span className="text-sm font-mono" style={{ color: 'var(--muted)' }}>
            {state.titleColor || '#FFFFFF'}
          </span>
        </div>
      </div>

      <div>
        <p className="text-sm font-semibold mb-2" style={{ color: 'var(--ink)' }}>
          Pola formularza
        </p>
        <div className="flex flex-col gap-2">
          {FIELD_CHECKS.map((field) => (
            <label key={field} className="flex items-center gap-2.5 text-sm cursor-pointer" style={{ color: 'var(--ink)' }}>
              <input type="checkbox" defaultChecked className="accent-[var(--brand)] w-4 h-4" />
              {field}
            </label>
          ))}
        </div>
      </div>

      <div>
        <p className="text-sm font-semibold mb-1" style={{ color: 'var(--ink)' }}>
          Przynależność uczestnika
        </p>
        <p className="text-xs mb-2" style={{ color: 'var(--muted)' }}>
          Pytanie w kroku „Dane zgłaszającego”: o parafię (wpis) albo o wspólnotę (lista).
        </p>
        <AffiliationSelect value={state.affiliationField} onChange={(v) => update({ affiliationField: v })} />
      </div>

      <div>
        <p className="text-sm font-semibold mb-1" style={{ color: 'var(--ink)' }}>
          Diety do wyboru
        </p>
        <p className="text-xs mb-2" style={{ color: 'var(--muted)' }}>
          Włącz tylko te, które kuchnia przygotuje. Gość zaznacza je przy każdym uczestniku w kroku „Preferencje”.
        </p>
        <DietOptionsSelect value={state.diets} onChange={(v) => update({ diets: v })} />
      </div>

      <div>
        <p className="text-sm font-semibold mb-2" style={{ color: 'var(--ink)' }}>
          Języki strony
        </p>
        <p className="text-xs mb-2" style={{ color: 'var(--muted)' }}>
          PL i EN są zawsze dostępne dla gości. IT, KO, ZH — zaznacz, żeby dodać tę wersję.
        </p>
        <div className="flex gap-2">
          {(
            [
              { key: 'langPL', label: 'PL' },
              { key: 'langEN', label: 'EN' },
              { key: 'langIT', label: 'IT' },
              { key: 'langKO', label: 'KO' },
              { key: 'langZH', label: 'ZH' },
            ] as const
          ).map((l) => (
            <button
              key={l.key}
              onClick={() => update({ [l.key]: !state[l.key] })}
              className="px-3 py-1.5 rounded-full text-sm border font-semibold transition-colors"
              style={{
                borderColor: state[l.key] ? 'var(--brand)' : 'var(--border)',
                background: state[l.key] ? 'var(--brand-soft)' : 'transparent',
                color: state[l.key] ? 'var(--brand)' : 'var(--muted)',
              }}
            >
              {l.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

// ── Success screen ────────────────────────────────────────────────────────────

function SuccessScreen({
  slug,
  onClose,
  invites,
  skippedConfirmed = 0,
}: {
  slug: string
  onClose: () => void
  invites?: InvitationItem[]
  /** Ile rodzin z listy potwierdzonych pominięto jako możliwe duplikaty. */
  skippedConfirmed?: number
}) {
  const publicUrl = `${PUBLIC_BASE}/r/${slug}`
  const hasInvites = (invites?.length ?? 0) > 0
  return (
    <div className="flex flex-col items-center gap-5 py-8 px-4 text-center">
      <CheckCircle size={48} style={{ color: 'var(--ok)' }} />
      <div>
        <p className="font-bold text-lg" style={{ color: 'var(--ink)' }}>Event utworzony!</p>
        <p className="text-sm mt-1" style={{ color: 'var(--muted)' }}>
          Strona rejestracyjna jest dostępna pod adresem:
        </p>
      </div>
      <a
        href={publicUrl}
        target="_blank"
        rel="noopener noreferrer"
        className="px-4 py-2 rounded-[12px] text-sm font-mono break-all transition-colors hover:opacity-80"
        style={{ background: 'var(--brand-soft)', color: 'var(--brand)' }}
      >
        {publicUrl}
      </a>

      {hasInvites && (
        <div className="w-full text-left flex flex-col gap-2 mt-1">
          <p className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
            Linki dla zaproszonych ({invites!.length})
          </p>
          <p className="text-xs" style={{ color: 'var(--muted)' }}>
            Zaproszenia (i potwierdzenia dla osób dodanych jako potwierdzone) poszły mailem. Możesz też przekazać link bezpośrednio:
          </p>
          {skippedConfirmed > 0 && (
            <p className="text-xs font-medium px-3 py-2 rounded-[8px]" style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}>
              Pominięto {skippedConfirmed} {skippedConfirmed === 1 ? 'rodzinę' : 'rodzin(y)'} z listy potwierdzonych jako możliwe duplikaty
              (np. małżonek wpisany też osobno). Dodasz je w „Edytuj event” ▸ Zaproszeni goście.
            </p>
          )}
          <div className="flex flex-col gap-2 max-h-72 overflow-y-auto">
            {invites!.map((inv) => {
              const link = inv.link || `${PUBLIC_BASE}/i/${inv.token}`
              const preconfirmed = inv.confirmedBy === 'ADMIN'
              const waText = encodeURIComponent(
                preconfirmed
                  ? `${inv.firstName}, Twój udział w wydarzeniu jest potwierdzony. Jeśli masz wymagania żywieniowe, podaj je tutaj:\n${link}`
                  : `${inv.firstName}, zapraszamy Cię na wydarzenie. Udział potwierdzisz swoim osobistym linkiem:\n${link}`,
              )
              const waHref = `https://wa.me/${(inv.phone ?? '').replace(/\D/g, '')}?text=${waText}`
              return (
                <div
                  key={inv.id}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-[10px]"
                  style={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }}
                >
                  <div className="min-w-0">
                    <p className="text-sm font-medium truncate" style={{ color: 'var(--ink)' }}>
                      {inv.firstName} {inv.lastName}
                      {preconfirmed && (
                        <span className="ml-2 text-[11px] font-semibold" style={{ color: 'var(--ok)' }}>potwierdzony</span>
                      )}
                    </p>
                    <p className="text-xs font-mono truncate" style={{ color: 'var(--faint)' }}>{link}</p>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() => { void navigator.clipboard.writeText(link) }}
                      className="text-xs font-medium px-2.5 py-1 rounded-[8px]"
                      style={{ background: 'var(--surface)', color: 'var(--brand)', border: '1px solid var(--border)', cursor: 'pointer' }}
                    >
                      Kopiuj
                    </button>
                    <a
                      href={waHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-xs font-medium px-2.5 py-1 rounded-[8px] no-underline"
                      style={{ background: '#25D36618', color: '#128C7E', border: '1px solid #25D36655' }}
                    >
                      WhatsApp
                    </a>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      <Button onClick={onClose} size="sm" className="mt-2">
        Zamknij
      </Button>
    </div>
  )
}

// ── EventWizard ───────────────────────────────────────────────────────────────

interface EventWizardProps {
  onCancel: () => void
  onSuccess?: () => void
  /** Gdy ustawione → tryb edycji istniejącego eventu. */
  editTarget?: { instanceId: string; seriesId: string; slug: string }
}

export default function EventWizard({ onCancel, onSuccess, editTarget }: EventWizardProps) {
  const isEdit = !!editTarget
  const [step, setStep] = useState(0)
  const [state, setState] = useState<WizardState>({
    eventType: 'one_time',
    name: '',
    description: '',
    dateStart: '',
    dateEnd: '',
    regOpenDate: '',
    regOpenTime: '',
    regOpenWasFuture: false,
    nights: '1',
    location: '',
    capacity: '',
    unlisted: false,
    payOnline: true,
    payTransfer: true,
    payCash: false,
    payLeader: false,
    leaderPct: '50',
    payFree: false,
    currency: 'PLN',
    rooms: [],
    newRoom: { name: '', model: 'os/noc', capacity: '', price: '', quantity: '', reserved: '', tag: '' },
    // Cennik — pola kwotowe startują PUSTE (admin wpisuje sam, bez auto-wypełniania).
    formationFee: '',
    mealsFee: '',
    ageBrackets: defaultAgeBrackets(),
    optionsForm: {
      transport: '',
      bedding: '',
    },
    // Kody rabatowe startują PUSTE — żaden kod (np. ICPE10) nie jest aktywny, dopóki admin go nie doda.
    discountRows: [],
    planForm: EMPTY_PLAN_FORM,
    slug: '',
    slugTouched: false,
    color: 'blue',
    heroImageUrl: '',
    titleColor: '#FFFFFF',
    supertitle: '',
    langPL: true,
    // EN jest zawsze dostępny dla gości (jak w edycji eventu) — domyślnie zaznaczony.
    langEN: true,
    langIT: false,
    langKO: false,
    langZH: false,
    invitees: '',
    confirmedInvitees: '',
    confirmedSendMail: true,
    noAccommodation: false,
    optionalStay: false,
    donationEnabled: false,
    overnightMeals: '0',
    program: [],
    guests: [],
    editLang: 'pl',
    nameI18n: {},
    descriptionI18n: {},
    locationI18n: {},
    supertitleI18n: {},
    affiliationField: '',
    diets: [],
  })
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const stalePanel = usePanelStale()
  const [createdSlug, setCreatedSlug] = useState<string | null>(null)
  const [createdInvites, setCreatedInvites] = useState<InvitationItem[]>([])
  const [skippedConfirmed, setSkippedConfirmed] = useState(0)
  const [loadingEdit, setLoadingEdit] = useState(isEdit)

  useEffect(() => {
    if (!editTarget) return
    let cancelled = false
    setLoadingEdit(true)
    getEventEditConfig(editTarget.slug)
      .then((cfg) => {
        if (!cancelled) setState((prev) => mapEditConfigToState(prev, cfg, editTarget.slug))
      })
      .catch((e: unknown) => {
        if (!cancelled) setSubmitError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!cancelled) setLoadingEdit(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editTarget?.slug])

  function update(partial: Partial<WizardState>) {
    setState((prev) => {
      const next = { ...prev, ...partial }
      // Slug tworzy się z nazwy PL, dopóki admin nie wpisze własnego (w edycji slug jest już ustalony).
      if (!isEdit && !next.slugTouched && ('name' in partial || 'slugTouched' in partial)) {
        next.slug = slugifyEventName(next.name)
      }
      return next
    })
  }

  // „Bez noclegu" → pomijamy tylko Pokoje (2); Cennik (3) zostaje, żeby dało się ustawić opłatę formacyjną.
  const activeSteps = state.noAccommodation ? [0, 1, 3, 4] : [0, 1, 2, 3, 4]
  const curIdx = Math.max(0, activeSteps.indexOf(step))
  // Krok poza aktywną ścieżką (np. po zaznaczeniu „Bez noclegu") → pokazujemy krok z paska, nie pusty ekran.
  const shownStep = activeSteps[curIdx]
  const isLast = curIdx === activeSteps.length - 1
  const goNext = () => setStep(activeSteps[Math.min(activeSteps.length - 1, curIdx + 1)])
  const goPrev = () => (curIdx === 0 ? onCancel() : setStep(activeSteps[curIdx - 1]))

  async function handlePublish() {
    // Nowa wersja panelu na serwerze → ta karta nie zapisuje (mogłaby skasować nowsze ustawienia).
    if (stalePanel) { setSubmitError(STALE_SAVE_MESSAGE); return }
    if (!state.name) { setSubmitError('Podaj nazwę eventu.'); return }
    if (!state.slug) { setSubmitError('Podaj slug (adres strony).'); return }
    if (!state.dateStart) { setSubmitError('Podaj datę rozpoczęcia.'); return }
    if (state.optionalStay && !state.noAccommodation && (parseInt(state.nights) || 0) < 1) {
      setSubmitError('Nocleg opcjonalny wymaga liczby nocy co najmniej 1 (np. nocleg z piątku na sobotę = 1). Przy 0 nocach pokoje kosztują 0 zł.')
      return
    }
    if (!state.payFree && state.eventType !== 'invite' && planFormError(state.planForm)) {
      setSubmitError(planFormError(state.planForm))
      setStep(3)
      return
    }

    setSubmitting(true)
    setSubmitError(null)

    try {
      const nights = state.noAccommodation ? 0 : parseInt(state.nights) || 0
      const paymentMethods: string[] = []
      if (state.payOnline) paymentMethods.push('ONLINE')
      if (state.payTransfer) paymentMethods.push('BANK_TRANSFER')
      if (state.payCash) paymentMethods.push('CASH')
      if (state.payLeader) paymentMethods.push('LEADER_DEPOSIT')

      // Compute endsAt: if dateEnd provided use it, else dateStart + nights days
      const endsAt = state.dateEnd
        ? new Date(`${state.dateEnd}T22:00:00`).toISOString()
        : new Date(new Date(`${state.dateStart}T14:00:00`).getTime() + nights * 86400000 + 8 * 3600000).toISOString()
      const startsAt = new Date(`${state.dateStart}T14:00:00`).toISOString()

      // Build full pricing config from wizard state
      const pricingConfig = buildPricingConfig(state)

      // Języki strony: zaznaczone w kroku „Strona" + każdy, w którym wpisano tłumaczenia.
      const locales: string[] = []
      if (state.langPL) locales.push('pl')
      if (state.langEN || hasContentIn(state, 'en')) locales.push('en')
      for (const o of OPTIONAL_LANGS) if (state[o.flag] || hasContentIn(state, o.lang)) locales.push(o.lang)
      if (locales.length === 0) locales.push('pl')

      // Mapy językowe {pl, en, it} — ten sam format, który zapisuje „Edytuj event".
      const title = withPl(state.name, state.nameI18n)
      const description = withPl(state.description, state.descriptionI18n)
      const supertitle = withPl(state.supertitle, state.supertitleI18n)
      const locTr = cleanTr({ en: state.locationI18n.en ?? '', it: state.locationI18n.it ?? '' })

      const theme: Record<string, unknown> = {
        primaryColor: COLOR_MAP[state.color],
      }
      if (state.heroImageUrl) theme.heroImageUrl = state.heroImageUrl
      if (state.titleColor) theme.titleColor = state.titleColor
      if (Object.keys(supertitle).length) {
        // Bez tłumaczeń zostaje zwykły tekst (jak dotąd); z tłumaczeniami — mapa językowa.
        theme.supertitle = Object.keys(supertitle).length === 1 && supertitle.pl ? supertitle.pl : supertitle
      }

      const customFields = {
        program: state.program
          .filter((r) => r.time.trim() || Object.keys(withPl(r.item, r.itemI18n)).length)
          .map((r) => ({ time: r.time.trim(), item: withPl(r.item, r.itemI18n) })),
        // `pl` = wersja, z której zrobiono tłumaczenie (strona porównuje ją z aktualnym miejscem).
        locationI18n: state.location.trim() && Object.keys(locTr).length ? { pl: state.location.trim(), ...locTr } : null,
        specialGuests: guestsToSave(state.guests),
        affiliationField: state.affiliationField || null,
        diets: state.diets,
      }

      // Tryb edycji — aktualizujemy istniejący event i kończymy.
      if (editTarget) {
        await updateEventInstance(editTarget.instanceId, {
          title: { ...title, pl: state.name.trim() },
          startsAt,
          endsAt,
          ...(localInputsToIso(state.regOpenDate, state.regOpenTime)
            ? { registrationOpensAt: localInputsToIso(state.regOpenDate, state.regOpenTime)! }
            : state.regOpenWasFuture ? { registrationOpensAt: new Date().toISOString() } : {}),
          location: state.location || null,
          nights,
          capacity: state.capacity ? parseInt(state.capacity) : null,
          paymentMethods,
          // Nakładamy pola kreatora na oryginalny cennik: poziomy cen, dodatki z limitem i wszystkie pola,
          // których kreator nie edytuje, zostają bez zmian.
          pricingConfig: mergePricingConfig(state.origPricing, pricingConfig, WIZARD_MANAGED),
          unlisted: state.unlisted,
          _client: clientStamp(state.configRev),
        })
        await configureSeriesPage(editTarget.seriesId, {
          slug: state.slug,
          // Motyw: pola, których kreator nie ma (np. tag nad tytułem), zostają z oryginału.
          theme: overlayKnown(state.origTheme, theme, ['primaryColor', 'heroImageUrl', 'titleColor', 'supertitle']),
          enabledFields: { phone: true, address: true, dietary: true, children: true },
          locales,
          isEvergreen: state.eventType === 'evergreen',
        })
        setCreatedSlug(state.slug)
        onSuccess?.()
        return
      }

      // Step 1: create series
      const series = await createEventSeries({
        type: mapEventType(state.eventType),
        title: { ...title, pl: state.name.trim() },
        description: Object.keys(description).length ? description : undefined,
        startsAt,
        endsAt,
        location: state.location || undefined,
        nights,
        capacity: state.capacity ? parseInt(state.capacity) : undefined,
        paymentMethods,
        pricingConfig,
        // Start zapisów: wskazana data i godzina albo „od razu".
        registrationOpensAt: localInputsToIso(state.regOpenDate, state.regOpenTime) ?? new Date().toISOString(),
        registrationClosesAt: startsAt,
        // Ukryty od pierwszej chwili — event nie pojawia się na stronie głównej nawet na moment.
        ...(state.unlisted ? { unlisted: true } : {}),
      })

      const seriesId = series.id
      const instanceId = series.instances[0]?.id
      if (!instanceId) throw new Error('Backend nie zwrócił instanceId')

      // Step 2: add room types
      // „Bez noclegu” → żadnych typów pokoi, nawet jeśli zostały w kroku „Pokoje”.
      for (const r of state.noAccommodation ? [] : state.rooms) {
        await addRoomType(instanceId, {
          name: withPl(r.name, r.nameI18n),
          capacity: parseInt(r.capacity) || 1,
          pricingModel: mapPricingModel(r.model),
          price: parseFloat(r.price) || 0,
          quantity: parseInt(r.quantity) || 1,
        })
      }

      // Step 3: configure page (locales + theme policzone wyżej)
      await configureSeriesPage(seriesId, {
        slug: state.slug,
        theme,
        customFields,
        enabledFields: { phone: true, address: true, dietary: true, children: true },
        locales,
        isEvergreen: state.eventType === 'evergreen',
      })

      // Event „na zaproszenie" → utwórz zaproszenia i pokaż linki.
      if (state.eventType === 'invite') {
        const parsed = parseInvitees(state.invitees)
        if (parsed.length > 0) {
          const created = await createInvitations(instanceId, parsed)
          setCreatedInvites(created)
        }
        // Od razu potwierdzeni — osoba z listy zaproszonych zostaje potwierdzona (confirmExisting),
        // możliwe duplikaty małżonków są pomijane i zgłaszane na ekranie sukcesu.
        const households = parseHouseholdLines(state.confirmedInvitees).filter((p) => !p.error).map((p) => p.household)
        if (households.length > 0) {
          const res = await createConfirmedInvitations(instanceId, households, {
            sendEmails: state.confirmedSendMail,
            confirmExisting: true,
          })
          setCreatedInvites(res.items)
          setSkippedConfirmed(new Set(res.conflicts.map((c) => c.index)).size)
        }
      }

      setCreatedSlug(state.slug)
      onSuccess?.()
    } catch (e: unknown) {
      setSubmitError(e instanceof Error ? e.message : String(e))
    } finally {
      setSubmitting(false)
    }
  }

  if (loadingEdit) {
    return (
      <div
        className="rounded-[20px] border px-6 py-16 text-center"
        style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
      >
        <p className="text-sm" style={{ color: 'var(--faint)' }}>Wczytywanie danych eventu…</p>
      </div>
    )
  }

  if (createdSlug) {
    return (
      <div
        className="rounded-[20px] border"
        style={{
          background: 'var(--surface)',
          borderColor: 'var(--border)',
          boxShadow: '0 2px 12px rgba(0,0,0,0.06)',
        }}
      >
        <SuccessScreen slug={createdSlug} onClose={onCancel} invites={createdInvites} skippedConfirmed={skippedConfirmed} />
      </div>
    )
  }

  return (
    <div className="grid gap-6" style={{ gridTemplateColumns: '1fr 360px' }}>
      {/* Left */}
      <div
        className="rounded-[20px] border flex flex-col"
        style={{
          background: 'var(--surface)',
          borderColor: 'var(--border)',
          boxShadow: '0 2px 12px rgba(0,0,0,0.06)',
        }}
      >
        {/* Step bar */}
        <div
          className="flex items-center gap-0 px-6 pt-6 pb-5"
          style={{ borderBottom: '1px solid var(--border)' }}
        >
          {activeSteps.map((si, i) => {
            const label = STEP_LABELS[si]
            const done = i < curIdx
            const active = si === shownStep
            return (
              <div key={label} className="flex items-center">
                <button
                  type="button"
                  // Każdy krok z paska prowadzi dokładnie do siebie (wstecz i w przód) — publikacja i tak sprawdza całość.
                  onClick={() => { setSubmitError(null); setStep(si) }}
                  disabled={submitting}
                  title={label}
                  aria-label={`Krok ${i + 1}: ${label}`}
                  aria-current={active ? 'step' : undefined}
                  className={cn(
                    'flex items-center gap-2 text-sm font-medium transition-colors cursor-pointer',
                    active
                      ? 'text-[var(--brand)]'
                      : done
                      ? 'text-[var(--ok)]'
                      : 'text-[var(--faint)] hover:text-[var(--ink)]',
                  )}
                >
                  <span
                    className="inline-flex items-center justify-center rounded-full text-xs font-bold"
                    style={{
                      width: 22,
                      height: 22,
                      background: active ? 'var(--brand)' : done ? 'var(--ok)' : 'var(--surface-3)',
                      color: active || done ? '#fff' : 'var(--faint)',
                    }}
                  >
                    {i + 1}
                  </span>
                  <span className="hidden sm:block">{label}</span>
                </button>
                {i < activeSteps.length - 1 && (
                  <span className="mx-2 text-xs" style={{ color: 'var(--border)' }}>
                    /
                  </span>
                )}
              </div>
            )
          })}
        </div>

        {/* Step content */}
        <div className="flex-1 p-6">
          {shownStep === 0 && <Step0Type state={state} update={update} />}
          {shownStep === 1 && <Step1Details state={state} update={update} />}
          {shownStep === 2 && <Step2Rooms state={state} update={update} />}
          {shownStep === 3 && <Step3Pricing state={state} update={update} />}
          {shownStep === 4 && <Step4Page state={state} update={update} />}
        </div>

        {/* Error */}
        {submitError && (
          <div
            className="mx-6 mb-2 px-4 py-3 rounded-[12px] text-sm"
            style={{ background: 'var(--err-soft)', color: 'var(--err)', border: '1px solid var(--err)' }}
          >
            {submitError}
          </div>
        )}

        {/* Footer */}
        <div
          className="flex items-center justify-between px-6 py-4"
          style={{ borderTop: '1px solid var(--border)' }}
        >
          <Button
            variant="ghost"
            size="sm"
            onClick={goPrev}
            disabled={submitting}
          >
            {curIdx === 0 ? 'Anuluj' : 'Wstecz'}
          </Button>
          <Button
            variant={isLast ? 'cta' : 'default'}
            size="sm"
            onClick={() => {
              if (isLast) {
                void handlePublish()
              } else {
                goNext()
              }
            }}
            disabled={submitting || (isLast && stalePanel)}
            title={isLast && stalePanel ? STALE_SAVE_MESSAGE : undefined}
          >
            {isLast ? (submitting ? 'Tworzenie...' : 'Publikuj stronę') : 'Dalej'}
          </Button>
        </div>
      </div>

      {/* Right: live preview */}
      <div>
        <p className="text-xs font-semibold mb-3 uppercase tracking-wider" style={{ color: 'var(--faint)' }}>
          Podgląd
        </p>
        <LivePreview state={state} />
      </div>
    </div>
  )
}
