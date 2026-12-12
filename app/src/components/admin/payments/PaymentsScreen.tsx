import { useState, useEffect, useCallback, Fragment } from 'react'
import { pickRememberedEvent, rememberEvent } from '@/lib/selectedEvent'
import { Search, Check, Wallet, RefreshCw, Plus, ChevronDown, ChevronUp, Undo2, RotateCcw, AlertTriangle, Trash2 } from 'lucide-react'
import { useAutoRefresh } from '@/hooks/useAutoRefresh'
import Button from '@/components/ui/Button'
import Badge from '@/components/ui/Badge'
import {
  getAdminInstances, getAdminRegistrations, markRegistrationPaid, getInstanceFinance, getRegistrationPayments,
  addRegistrationPayment, voidRegistrationPayment, refundPayment, resolveRefund, deleteTestPayment, refreshPaymentFee,
  type InstanceFinance, type RegistrationPayments, type RegistrationPaymentRow, type PaymentRefundRow,
} from '@/lib/api'
import { parseRefundAmount } from '@icpe/shared'
import ConfirmDialog from '@/components/admin/ConfirmDialog'
import PaymentsLedgerPanel from './PaymentsLedgerPanel'
import type { RegistrationDto, EventInstanceDto } from '@icpe/shared'

type Filter = 'all' | 'paid' | 'pending' | 'overdue'

function resolveTitle(title: unknown): string {
  if (typeof title === 'string') return title
  if (title && typeof title === 'object') {
    const t = title as Record<string, string>
    return t.pl ?? t.en ?? t.it ?? ''
  }
  return ''
}

type Method = 'ONLINE' | 'BANK_TRANSFER' | 'CASH' | 'LEADER_DEPOSIT'

/**
 * Metoda płatności w jednym zapisie. Lista zgłoszeń z API używa wartości kontraktu Personal OS
 * (`card` = online, `transfer`, `cash`, `leader_deposit`), a wpłaty — wielkich liter (`ONLINE`, `BANK_TRANSFER`…).
 */
function normMethod(m?: string | null): Method | null {
  const v = String(m ?? '').trim().toLowerCase()
  if (v === 'online' || v === 'card') return 'ONLINE'
  if (v === 'bank_transfer' || v === 'transfer') return 'BANK_TRANSFER'
  if (v === 'cash') return 'CASH'
  if (v === 'leader_deposit' || v === 'leader') return 'LEADER_DEPOSIT'
  return null
}

function methodLabel(m?: string | null): string {
  const v = normMethod(m)
  if (v === 'ONLINE') return 'Online'
  if (v === 'BANK_TRANSFER') return 'Przelew'
  if (v === 'CASH') return 'Gotówka'
  if (v === 'LEADER_DEPOSIT') return 'Zaliczka u lidera'
  return '—'
}

/** Operatorzy płatności online — w kolumnie „Metoda” pokazujemy konkretnego (będzie ich kilka). */
const ONLINE_OPERATORS: Record<string, string> = { tpay: 'Tpay', stripe: 'Stripe' }
const OTHER_SOURCES: Record<string, string> = { 'bank-import': 'przelew', panel: 'wpis ręczny', manual: 'wpis ręczny', mock: 'online (test)' }

/**
 * Kolumna „Metoda”: operator zaksięgowanych wpłat online („Tpay”, „Tpay + przelew”, „Tpay + wpis ręczny”);
 * wybrana płatność online bez wpłaty online → „Online (bez wpłaty)”; pozostałe metody jak dotąd.
 * `paidProviders` przychodzi z API (starsze API go nie zwraca — wtedy zostaje sama wybrana metoda).
 */
function methodCell(r: RegistrationDto): string {
  const provs = r.paidProviders ?? []
  const operators = provs.filter((p) => ONLINE_OPERATORS[p]).map((p) => ONLINE_OPERATORS[p])
  if (operators.length > 0) {
    const rest = [...new Set(provs.filter((p) => !ONLINE_OPERATORS[p]).map((p) => OTHER_SOURCES[p] ?? p))]
    return [...operators, ...rest].join(' + ')
  }
  // Brak aktywnej wpłaty online, ale była wpłata online zwrócona w całości → „Stripe (zwrócono)”.
  const refundedOps = (r.refundedProviders ?? []).filter((p) => ONLINE_OPERATORS[p]).map((p) => ONLINE_OPERATORS[p])
  if (refundedOps.length > 0) {
    const rest = [...new Set(provs.map((p) => OTHER_SOURCES[p] ?? p))]
    return [`${refundedOps.join(' + ')} (zwrócono)`, ...rest].join(' + ')
  }
  const chosen = normMethod(r.paymentMethod)
  if (chosen === 'ONLINE') return provs.length > 0 ? 'Online (wpłata poza operatorem)' : 'Online (bez wpłaty)'
  return methodLabel(chosen)
}

/** Kwota z walutą: PLN → „120 zł”, inne → „120 EUR” (waluta zgłoszenia / wpłaty; nazwa funkcji historyczna). */
function zl(n: number, currency?: string | null): string {
  const v = Math.round((Number(n) || 0) * 100) / 100
  const cur = String(currency || 'PLN').toUpperCase()
  return `${Number.isInteger(v) ? v : v.toFixed(2).replace('.', ',')} ${cur === 'PLN' ? 'zł' : cur}`
}
/** Prowizja jako procent kwoty rozliczonej wpłaty, np. „ (4,37%)”; pusty napis, gdy brak danych. */
function feePct(fee: number | null | undefined, settled: number | null | undefined): string {
  const f = Number(fee), s = Number(settled)
  if (!Number.isFinite(f) || !Number.isFinite(s) || s <= 0) return ''
  return ` (${((f / s) * 100).toFixed(2).replace('.', ',')}%)`
}
const curOf = (r: { currency?: string | null }) => String(r.currency || 'PLN').toUpperCase()
/** Nazwa operatora wpłaty online („Tpay” / „Stripe”); dla innych źródeł pusty napis. */
const operatorOf = (p: { provider?: string | null }) => ONLINE_OPERATORS[String(p.provider ?? '')] ?? ''
/** Znacznik sporu (chargeback) przy wpłacie Stripe. */
function disputeLabel(d?: { status?: string } | null): string {
  if (!d) return ''
  return d.status === 'lost' ? 'SPÓR PRZEGRANY' : d.status === 'won' ? 'SPÓR WYGRANY' : d.status === 'warning_closed' ? 'SPÓR ZAMKNIĘTY' : 'SPÓR'
}

/** Data `YYYY-MM-DD` → `20.04.2027` (bez przesunięć stref czasowych). */
function plDate(d?: string | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d ?? ''))
  return m ? `${m[3]}.${m[2]}.${m[1]}` : ''
}

/** Chwila ISO → `25.11.2026 21:07` w czasie przeglądarki. */
function plDateTime(iso?: string | null): string {
  const d = new Date(String(iso ?? ''))
  if (Number.isNaN(d.getTime())) return ''
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

const REFUND_STATUS: Record<PaymentRefundRow['status'], string> = {
  DONE: 'wykonany',
  PENDING: 'w toku',
  UNCERTAIN: 'DO WYJAŚNIENIA',
  FAILED: 'odrzucony — nic nie zwrócono',
}
/** Zlecenie „w toku” starsze niż 2 min = przerwane w trakcie (np. restart serwera) → do wyjaśnienia. */
const isUnresolved = (f: PaymentRefundRow) => f.status === 'UNCERTAIN' || (f.status === 'PENDING' && Date.now() - new Date(f.createdAt).getTime() > 2 * 60_000)

function todayIso(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

export default function PaymentsScreen() {
  const [instances, setInstances] = useState<EventInstanceDto[]>([])
  const [selectedInstanceId, setSelectedInstanceId] = useState<string>('')
  const [regs, setRegs] = useState<RegistrationDto[]>([])
  const [loadingInstances, setLoadingInstances] = useState(true)
  const [loadingRegs, setLoadingRegs] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [busyId, setBusyId] = useState<string | null>(null)
  // Finanse eventu z API (zadatki, zaległości, prognoza wg terminów) + rozwinięte zgłoszenie (wpłaty).
  const [finance, setFinance] = useState<InstanceFinance | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [detail, setDetail] = useState<RegistrationPayments | null>(null)
  const [payAmount, setPayAmount] = useState('')
  const [payDate, setPayDate] = useState(todayIso())
  const [payMethod, setPayMethod] = useState<'BANK_TRANSFER' | 'CASH' | 'ONLINE'>('BANK_TRANSFER')
  const [payNote, setPayNote] = useState('')
  // Zwrot wpłaty online (Tpay / Stripe): okno potwierdzenia (wpłata, kwota, powód, powiadomienie gościa).
  const [refundOf, setRefundOf] = useState<{ payment: RegistrationPaymentRow; guest: string } | null>(null)
  const [refundAmount, setRefundAmount] = useState('')
  const [refundReason, setRefundReason] = useState('')
  const [refundNotify, setRefundNotify] = useState(true)
  const [refundBusy, setRefundBusy] = useState(false)
  const [refundErr, setRefundErr] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null)
  // Trwałe usunięcie wpłaty TESTOWEJ Tpay (sprzątanie po testach) — okno potwierdzenia.
  const [deleteTestOf, setDeleteTestOf] = useState<{ payment: RegistrationPaymentRow; guest: string } | null>(null)
  const [deleteTestBusy, setDeleteTestBusy] = useState(false)
  const [deleteTestErr, setDeleteTestErr] = useState<string | null>(null)
  // Księga eventu (kafle „Online — prowizje i netto”, CSV): przeładowanie po zwrocie / usunięciu / odświeżeniu prowizji.
  const [ledgerKey, setLedgerKey] = useState(0)
  const [feeBusyId, setFeeBusyId] = useState<string | null>(null)

  useEffect(() => {
    setLoadingInstances(true)
    getAdminInstances()
      .then((list) => {
        setInstances(list)
        if (list.length > 0) setSelectedInstanceId(pickRememberedEvent(list, (list.find((i) => !i.archived) ?? list[0]).id))
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setLoadingInstances(false))
  }, [])

  const loadRegs = useCallback((instanceId: string) => {
    if (!instanceId) return
    setLoadingRegs(true)
    setError(null)
    getAdminRegistrations(instanceId)
      .then((list) => setRegs(list.filter((r) => r.status !== 'CANCELLED')))
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e))
        setRegs([])
      })
      .finally(() => setLoadingRegs(false))
    // Starsze API (przed wdrożeniem) nie ma tego adresu — wtedy zostają kafle liczone z listy.
    getInstanceFinance(instanceId).then(setFinance).catch(() => setFinance(null))
  }, [])

  // Odświeżanie w tle co 30 s (bez migania listy) — liczby zgłoszeń, wpłat i darowizn „na bieżąco".
  const { lastUpdatedAt, refreshing, refreshNow } = useAutoRefresh(
    async () => {
      if (!selectedInstanceId) return
      const list = await getAdminRegistrations(selectedInstanceId)
      setRegs(list.filter((r) => r.status !== 'CANCELLED'))
      await getInstanceFinance(selectedInstanceId).then(setFinance).catch(() => undefined)
    },
    { intervalMs: 30000, enabled: !!selectedInstanceId && busyId === null },
  )

  useEffect(() => {
    if (selectedInstanceId) loadRegs(selectedInstanceId)
  }, [selectedInstanceId, loadRegs])

  async function handleMarkPaid(r: RegistrationDto) {
    setBusyId(r.id)
    setError(null)
    try {
      await markRegistrationPaid(r.id)
      loadRegs(selectedInstanceId)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyId(null)
    }
  }

  /** Rozwija zgłoszenie: historia wpłat + formularz nowej wpłaty (kwota podpowiedziana z harmonogramu). */
  async function toggleOpen(r: RegistrationDto) {
    if (openId === r.id) { setOpenId(null); setDetail(null); return }
    setOpenId(r.id)
    setDetail(null)
    setPayNote('')
    setPayDate(todayIso())
    setPayMethod(normMethod(r.paymentMethod) === 'CASH' ? 'CASH' : 'BANK_TRANSFER')
    const hint = r.payment?.dueNow || r.payment?.nextDue?.amount || r.payment?.remaining || 0
    setPayAmount(hint > 0 ? String(hint) : '')
    try {
      setDetail(await getRegistrationPayments(r.id))
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  async function handleAddPayment(r: RegistrationDto) {
    const amount = parseFloat(payAmount.replace(',', '.'))
    if (!(amount > 0)) { setError('Podaj kwotę wpłaty większą od zera.'); return }
    setBusyId(r.id)
    setError(null)
    try {
      setDetail(await addRegistrationPayment(r.id, { amount, paidAt: payDate, method: payMethod, note: payNote.trim() || undefined }))
      setPayAmount('')
      setPayNote('')
      loadRegs(selectedInstanceId)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusyId(null)
    }
  }

  async function handleVoid(paymentId: string) {
    setError(null)
    try {
      setDetail(await voidRegistrationPayment(paymentId))
      loadRegs(selectedInstanceId)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  function openRefund(p: RegistrationPaymentRow, r: RegistrationDto) {
    setRefundOf({ payment: p, guest: `${r.contact.firstName} ${r.contact.lastName}`.trim() })
    setRefundAmount((p.refundable ?? 0).toFixed(2).replace('.', ','))
    setRefundReason('')
    setRefundNotify(true)
    setRefundErr(null)
  }

  /** Kwota z okna zwrotu: poprawna, > 0 i ≤ pozostałej z wpłaty (serwer sprawdza to samo jeszcze raz). */
  const refundMax = refundOf?.payment.refundable ?? 0
  /** operator i waluta zwracanej wpłaty (zwrot idzie w walucie wpłaty) */
  const refundOp = refundOf ? operatorOf(refundOf.payment) || 'Tpay' : 'Tpay'
  const refundCur = refundOf ? curOf(refundOf.payment) : 'PLN'
  const refundValue = parseRefundAmount(refundAmount)
  const refundValid = Number.isFinite(refundValue) && refundValue > 0 && Math.round(refundValue * 100) <= Math.round(refundMax * 100)

  async function handleRefund() {
    if (!refundOf || refundBusy || !refundValid) return
    setRefundBusy(true)
    setRefundErr(null)
    try {
      const res = await refundPayment(refundOf.payment.id, { amount: refundValue, reason: refundReason.trim() || undefined, notifyGuest: refundNotify })
      setDetail(res)
      setRefundOf(null)
      setNotice(res.uncertain
        ? { tone: 'warn', text: refundOp === 'Stripe'
            ? `Stripe nie potwierdził zwrotu ${zl(res.amount ?? refundValue, refundCur)} (przekroczony czas albo błąd połączenia). Nie wiadomo, czy zwrot się wykonał — NIE zlecaj go ponownie. Zwykle rozstrzygnie to samo zdarzenie Stripe w ciągu kilku minut; możesz też kliknąć „Sprawdź w Stripe” pod wpłatą. Organizator dostał mail.`
            : `Tpay nie potwierdził zwrotu ${zl(res.amount ?? refundValue, refundCur)} (przekroczony czas albo błąd połączenia). Nie wiadomo, czy zwrot się wykonał — NIE zlecaj go ponownie. Sprawdź transakcję w panelu Tpay i oznacz zwrot pod wpłatą jako wykonany albo niewykonany. Organizator dostał mail.` }
        : { tone: 'ok', text: `Zwrot ${zl(res.amount ?? refundValue, refundCur)} zlecony w ${refundOp}.${res.guestMail === 'sent' ? ' Gość dostał mail.' : res.guestMail === 'failed' ? ' Maila do gościa NIE udało się wysłać.' : ''}` })
      setLedgerKey((k) => k + 1)
      loadRegs(selectedInstanceId)
    } catch (e: unknown) {
      setRefundErr(e instanceof Error ? e.message.replace(/^API \d+:\s*/, '') : String(e))
      // Stan mógł się zmienić (np. zwrot odrzucony) — odświeżamy listę zwrotów pod wpłatą.
      if (openId) getRegistrationPayments(openId).then(setDetail).catch(() => undefined)
    } finally {
      setRefundBusy(false)
    }
  }

  async function handleDeleteTest() {
    if (!deleteTestOf || deleteTestBusy) return
    setDeleteTestBusy(true)
    setDeleteTestErr(null)
    try {
      const res = await deleteTestPayment(deleteTestOf.payment.id)
      setDetail(res)
      setNotice({ tone: 'ok', text: `Usunięto wpłatę testową ${zl(deleteTestOf.payment.amount, deleteTestOf.payment.currency)} (${deleteTestOf.guest}). Rozliczenie i status zgłoszenia zostały przeliczone.` })
      setDeleteTestOf(null)
      setLedgerKey((k) => k + 1)
      loadRegs(selectedInstanceId)
    } catch (e: unknown) {
      setDeleteTestErr(e instanceof Error ? e.message.replace(/^API \d+:\s*/, '') : String(e))
    } finally {
      setDeleteTestBusy(false)
    }
  }

  async function handleResolve(f: PaymentRefundRow, outcome: 'done' | 'failed', p?: RegistrationPaymentRow) {
    const op = (p && operatorOf(p)) || 'Tpay'
    const cur = p ? curOf(p) : 'PLN'
    const q = outcome === 'done'
      ? `Potwierdzasz, że w panelu ${op} zwrot ${zl(f.amount, cur)} JEST wykonany? Wpłata zostanie pomniejszona o tę kwotę, a gość dostanie mail (jeśli zaznaczono powiadomienie).`
      : `Potwierdzasz, że w panelu ${op} zwrotu ${zl(f.amount, cur)} NIE MA? Wpłata zostanie bez zmian, a zwrot będzie można zlecić ponownie.`
    if (!window.confirm(q)) return
    setError(null)
    try {
      setDetail(await resolveRefund(f.id, outcome))
      loadRegs(selectedInstanceId)
      setLedgerKey((k) => k + 1)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  /** Zwrot „do wyjaśnienia” wpłaty Stripe: serwer sam sprawdza listę zwrotów płatności w Stripe. */
  async function handleCheckInStripe(f: PaymentRefundRow) {
    setError(null)
    try {
      const res = await resolveRefund(f.id, 'check')
      setDetail(res)
      setNotice({ tone: res.done ? 'ok' : 'warn', text: res.message ?? (res.found ? 'Zwrot znaleziony w Stripe.' : 'W Stripe nie ma tego zwrotu.') })
      loadRegs(selectedInstanceId)
      setLedgerKey((k) => k + 1)
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message.replace(/^API \d+:\s*/, '') : String(e))
    }
  }

  /** „Odśwież prowizję” — ponowne doczytanie prowizji i netto wpłaty Stripe. */
  async function handleRefreshFee(p: RegistrationPaymentRow) {
    setError(null)
    setFeeBusyId(p.id)
    try {
      const res = await refreshPaymentFee(p.id)
      setDetail(res)
      setLedgerKey((k) => k + 1)
      if (res.fee?.charge === 'pending') setNotice({ tone: 'warn', text: 'Stripe nie udostępnił jeszcze danych o prowizji tej wpłaty (zwykle pojawiają się do godziny po płatności). Spróbuj później.' })
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message.replace(/^API \d+:\s*/, '') : String(e))
    } finally {
      setFeeBusyId(null)
    }
  }

  const isPaid = (r: RegistrationDto) => r.paymentStatus === 'PAID'
  /** Wpłacona kwota: suma wpłat z API, a na starszym API cała kwota opłaconego zgłoszenia. */
  const paidOf = (r: RegistrationDto) => (typeof r.paidAmount === 'number' ? Math.min(r.paidAmount, r.totalPrice ?? 0) : isPaid(r) ? (r.totalPrice ?? 0) : 0)

  const paidCount = regs.filter(isPaid).length
  const peopleCount = regs.reduce((s, r) => s + (r.participants?.length ?? 0), 0)
  const donationOf = (r: RegistrationDto) => Math.max(0, Number(r.options?.donation ?? 0) || 0)

  // Finanse eventu liczone OSOBNO per waluta zgłoszeń (bez sumowania różnych walut i bez przeliczeń kursowych).
  // Waluta bazowa eventu pierwsza; waluty bez zgłoszeń są ukryte.
  const baseCur = String(finance?.currency || 'PLN').toUpperCase()
  const moneyGroups = [...new Set([baseCur, ...regs.map(curOf)])]
    .sort((a, b) => (a === baseCur ? -1 : b === baseCur ? 1 : a.localeCompare(b)))
    .map((cur) => {
      const own = regs.filter((r) => curOf(r) === cur)
      const revenue = own.reduce((s, r) => s + paidOf(r), 0)
      const pendingAmount = own.reduce((s, r) => s + Math.max(0, (r.totalPrice ?? 0) - paidOf(r)), 0)
      // należności i pula darowizn (darowizna jest częścią kwoty zgłoszenia)
      const expectedTotal = revenue + pendingAmount
      return {
        cur, count: own.length, revenue, pendingAmount, expectedTotal,
        waiting: own.filter((r) => !isPaid(r)).length,
        donationsTotal: own.reduce((s, r) => s + donationOf(r), 0),
        donationsPaid: own.filter(isPaid).reduce((s, r) => s + donationOf(r), 0),
        donorsCount: own.filter((r) => donationOf(r) > 0).length,
        paidPct: expectedTotal > 0 ? Math.round((revenue / expectedTotal) * 100) : 0,
      }
    })
    .filter((g) => g.cur === baseCur || g.count > 0)
  const multiCurrency = moneyGroups.length > 1
  const financeGroups = finance ? (finance.byCurrency && finance.byCurrency.length ? finance.byCurrency : [finance]) : []

  const filtered = regs.filter((r) => {
    const q = search.toLowerCase()
    const matchSearch =
      !q ||
      r.contact.firstName.toLowerCase().includes(q) ||
      r.contact.lastName.toLowerCase().includes(q) ||
      r.contact.email.toLowerCase().includes(q)
    const matchFilter = filter === 'all' || (filter === 'paid' ? isPaid(r) : filter === 'overdue' ? (r.payment?.overdue ?? 0) > 0 : !isPaid(r))
    return matchSearch && matchFilter
  })

  const FILTERS: { id: Filter; label: string }[] = [
    { id: 'all', label: 'Wszystkie' },
    { id: 'paid', label: 'Opłacone' },
    { id: 'pending', label: 'Oczekujące' },
    { id: 'overdue', label: 'Zaległe' },
  ]

  function card(label: string, value: string, accent?: string, hint?: string) {
    return (
      <div className="rounded-[15px] border p-4 flex-1 min-w-[150px]" style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: '0 2px 12px rgba(0,0,0,0.06)' }}>
        <p className="text-xs uppercase tracking-wider" style={{ color: 'var(--faint)' }}>{label}</p>
        <p className="text-2xl font-bold mt-1" style={{ color: accent ?? 'var(--ink)' }}>{value}</p>
        {hint && <p className="text-xs mt-1" style={{ color: 'var(--muted)' }}>{hint}</p>}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Instance selector */}
      <div className="flex items-center gap-3 flex-wrap">
        <label className="text-sm font-medium" style={{ color: 'var(--ink)' }}>Event:</label>
        {loadingInstances ? (
          <span className="text-sm" style={{ color: 'var(--faint)' }}>Ładowanie...</span>
        ) : instances.length === 0 ? (
          <span className="text-sm" style={{ color: 'var(--faint)' }}>Brak eventów</span>
        ) : (
          <select
            value={selectedInstanceId}
            onChange={(e) => { rememberEvent(e.target.value); setSelectedInstanceId(e.target.value) }}
            className="rounded-[12px] border px-3 py-2 text-sm"
            style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)' }}
          >
            {instances.map((inst) => (
              <option key={inst.id} value={inst.id}>{resolveTitle(inst.title)} ({inst.archived ? 'ARCHIWUM' : inst.status})</option>
            ))}
          </select>
        )}
      </div>

      {error && (
        <div className="px-4 py-3 rounded-[12px] text-sm" style={{ background: 'var(--err-soft)', color: 'var(--err)', border: '1px solid var(--err)' }}>{error}</div>
      )}

      {notice && (
        <div className="px-4 py-3 rounded-[12px] text-sm flex items-start gap-3" role="status" style={notice.tone === 'ok' ? { background: 'var(--ok-soft)', color: 'var(--ok)', border: '1px solid var(--ok)' } : { background: 'var(--warn-soft)', color: 'var(--ink)', border: '1px solid var(--warn)' }}>
          <span className="flex-1">{notice.text}</span>
          <button type="button" onClick={() => setNotice(null)} className="text-xs font-semibold" style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer' }}>zamknij</button>
        </div>
      )}

      {/* Online — prowizje i netto per waluta + eksport dla księgowości (nowe API; na starszym sekcja jest ukryta) */}
      <PaymentsLedgerPanel
        instanceId={selectedInstanceId}
        eventTitle={resolveTitle(instances.find((i) => i.id === selectedInstanceId)?.title)}
        refreshKey={`${selectedInstanceId}-${ledgerKey}`}
      />

      {/* Summary */}
      <div className="flex gap-3 flex-wrap">
        {card('Zgłoszenia', String(regs.length), undefined, `${peopleCount} os.`)}
        {card('Opłacone', `${paidCount} / ${regs.length}`)}
      </div>
      {multiCurrency && (
        <p className="text-xs" style={{ color: 'var(--muted)' }}>
          Ten event ma zgłoszenia w kilku walutach. Kwoty są liczone osobno dla każdej waluty — nie są sumowane ani przeliczane po kursie.
        </p>
      )}
      {moneyGroups.map((g) => (
        <div key={g.cur} className="flex flex-col gap-2">
          {multiCurrency && (
            <p className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--ink)' }}>
              {g.cur} <span className="font-normal" style={{ color: 'var(--faint)' }}>· {g.count} zgłoszeń</span>
            </p>
          )}
          <div className="flex gap-3 flex-wrap">
            {card('Prognoza wpływów', zl(g.expectedTotal, g.cur), undefined, multiCurrency ? `suma kwot zgłoszeń w ${g.cur}` : 'suma kwot wszystkich zgłoszeń')}
            {card('Wpłacone', zl(g.revenue, g.cur), 'var(--ok)', `${g.paidPct}% prognozy`)}
            {card('Do wpłaty', zl(g.pendingAmount, g.cur), 'var(--warn)', `${g.waiting} zgłoszeń czeka`)}
            {card('Pula darowizn', zl(g.donationsTotal, g.cur), 'var(--brand)', g.donorsCount > 0 ? `wpłacone ${zl(g.donationsPaid, g.cur)} · ${g.donorsCount} darczyńców` : 'brak darowizn')}
          </div>
        </div>
      ))}

      {/* Zadatki, zaległości i prognoza wg terminów — gdy event ma harmonogram wpłat (osobno per waluta) */}
      {financeGroups.filter((fin) => fin.hasPlan).map((fin) => (
        <Fragment key={fin.currency}>
          {financeGroups.length > 1 && (
            <p className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--ink)' }}>Harmonogram wpłat — {fin.currency}</p>
          )}
          <div className="flex gap-3 flex-wrap">
            {card('Zadatki wpłacone', zl(fin.depositPaid, fin.currency), 'var(--ok)', `z ${zl(fin.depositRequired, fin.currency)} wymaganych · ${fin.depositPaidCount} / ${fin.registrations} zgłoszeń`)}
            {card('Wymagalne teraz', zl(fin.dueNow, fin.currency), fin.dueNow > 0 ? 'var(--warn)' : undefined, 'terminy, które już nadeszły')}
            {card('Po terminie', zl(fin.overdue, fin.currency), fin.overdue > 0 ? 'var(--err)' : undefined, `${fin.overdueCount} zgłoszeń z zaległością`)}
          </div>
          {fin.forecast.length > 0 && (
            <div className="rounded-[15px] border p-4" style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}>
              <p className="text-xs uppercase tracking-wider mb-2" style={{ color: 'var(--faint)' }}>Prognozowane wpłaty wg terminów{financeGroups.length > 1 ? ` — ${fin.currency}` : ''}</p>
              <div className="flex flex-col gap-1">
                {fin.forecast.map((f) => (
                  <div key={f.dueDate} className="flex items-center justify-between text-sm" style={{ color: 'var(--ink)' }}>
                    <span>
                      do {plDate(f.dueDate)}
                      {f.overdue && <span className="ml-2 text-xs font-semibold" style={{ color: 'var(--err)' }}>po terminie</span>}
                    </span>
                    <span><strong>{zl(f.amount, fin.currency)}</strong> <span className="text-xs" style={{ color: 'var(--muted)' }}>· {f.count} zgłoszeń</span></span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </Fragment>
      ))}
      <div className="flex items-center gap-2 text-xs" style={{ color: 'var(--faint)' }}>
        <button
          type="button"
          onClick={() => void refreshNow()}
          className="inline-flex items-center gap-1 rounded-[8px] border px-2 py-1"
          style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--muted)', cursor: 'pointer' }}
        >
          <RefreshCw size={12} className={refreshing ? 'animate-spin' : ''} /> Odśwież
        </button>
        <span>
          Odświeża się samo co 30 s{lastUpdatedAt ? ` · ostatnio ${lastUpdatedAt.toLocaleTimeString('pl-PL')}` : ''}. Kwoty zawierają darowizny; zgłoszenia anulowane pominięte.
        </span>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-2 px-3 rounded-[12px] border" style={{ background: 'var(--surface)', borderColor: 'var(--border)', height: 40, minWidth: 240 }}>
          <Search size={15} style={{ color: 'var(--faint)', flexShrink: 0 }} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Szukaj..." className="flex-1 text-sm bg-transparent outline-none" style={{ color: 'var(--ink)' }} />
        </div>
        <div className="flex items-center gap-1 p-1 rounded-[12px]" style={{ background: 'var(--surface-2)', border: '1px solid var(--border)' }}>
          {FILTERS.map((f) => (
            <button
              key={f.id}
              onClick={() => setFilter(f.id)}
              className="px-3 py-1.5 rounded-[9px] text-sm font-medium transition-all duration-150"
              style={filter === f.id ? { background: 'var(--surface)', color: 'var(--brand)', boxShadow: '0 1px 4px rgba(0,0,0,0.08)' } : { color: 'var(--muted)' }}
            >
              {f.label}
            </button>
          ))}
        </div>
      </div>

      {/* Table */}
      <div className="rounded-[15px] border overflow-hidden" style={{ background: 'var(--surface)', borderColor: 'var(--border)', boxShadow: '0 2px 12px rgba(0,0,0,0.06)' }}>
        {loadingRegs ? (
          <div className="px-5 py-8 text-center"><p className="text-sm" style={{ color: 'var(--faint)' }}>Ładowanie...</p></div>
        ) : filtered.length === 0 ? (
          <div className="px-5 py-8 text-center"><p className="text-sm" style={{ color: 'var(--faint)' }}>{regs.length === 0 ? 'Brak zgłoszeń dla tego eventu.' : 'Brak wyników.'}</p></div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm" style={{ borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border)', background: 'var(--surface-2)' }}>
                  {['Zgłaszający', 'Kwota', 'Wpłacono', 'Najbliższy termin', 'Metoda', 'Status', ''].map((h) => (
                    <th key={h} className="px-4 py-2.5 text-left text-xs font-semibold" style={{ color: 'var(--faint)' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filtered.map((r, i) => {
                  const paid = isPaid(r)
                  const isFree = (r.totalPrice ?? 0) === 0
                  const pay = r.payment
                  const paidSum = paidOf(r)
                  const open = openId === r.id
                  return (
                    <Fragment key={r.id}>
                    <tr style={{ borderBottom: !open && i < filtered.length - 1 ? '1px solid var(--border-2)' : undefined }}>
                      <td className="px-4 py-3">
                        <p className="font-medium" style={{ color: 'var(--ink)' }}>{r.contact.firstName} {r.contact.lastName}</p>
                        <p className="text-xs" style={{ color: 'var(--faint)' }}>{r.contact.email}</p>
                      </td>
                      <td className="px-4 py-3 font-semibold" style={{ color: 'var(--ink)' }}>{isFree ? 'Bezpłatne' : zl(r.totalPrice ?? 0, r.currency)}</td>
                      <td className="px-4 py-3" style={{ color: paidSum > 0 ? 'var(--ok)' : 'var(--faint)' }}>{isFree ? '—' : zl(paidSum, r.currency)}</td>
                      <td className="px-4 py-3" style={{ color: 'var(--muted)' }}>
                        {isFree || paid || !pay?.nextDue ? '—' : (
                          <span style={{ color: pay.overdue > 0 ? 'var(--err)' : 'var(--ink)' }}>
                            {zl(pay.nextDue.amount, r.currency)}{pay.hasPlan ? ` do ${plDate(pay.nextDue.dueDate)}` : ''}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3" style={{ color: 'var(--muted)' }}>{methodCell(r)}</td>
                      <td className="px-4 py-3">
                        {paid ? <Badge variant="ok">Opłacone</Badge>
                          : isFree ? <Badge variant="muted">—</Badge>
                          : (pay?.overdue ?? 0) > 0 ? <Badge variant="err">Zaległe {zl(pay!.overdue, r.currency)}</Badge>
                          : pay?.hasPlan && pay.depositPaid ? <Badge variant="ok">Zadatek wpłacony</Badge>
                          : paidSum > 0 ? <Badge variant="warn">Częściowo</Badge>
                          : r.paymentStatus === 'REFUNDED' ? <Badge variant="muted">Zwrócono</Badge>
                          : <Badge variant="warn">Oczekuje</Badge>}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap">
                        {!isFree && (
                          <Button size="sm" variant="outline" onClick={() => { void toggleOpen(r) }} aria-expanded={open}>
                            {open ? <ChevronUp size={14} /> : <ChevronDown size={14} />} Wpłaty
                          </Button>
                        )}
                        {!paid && !isFree && (
                          <Button size="sm" variant="default" className="ml-2" style={{ background: 'var(--ok)' }} disabled={busyId === r.id} onClick={() => { void handleMarkPaid(r) }}>
                            {busyId === r.id ? '...' : (<><Check size={14} /> Oznacz opłacone</>)}
                          </Button>
                        )}
                      </td>
                    </tr>
                    {open && (
                      <tr style={{ borderBottom: i < filtered.length - 1 ? '1px solid var(--border-2)' : undefined, background: 'var(--surface-2)' }}>
                        <td colSpan={7} className="px-4 py-3">
                          <div className="flex flex-col gap-3">
                            {/* Harmonogram */}
                            {(detail?.summary.schedule.length ?? 0) > 0 && (
                              <div className="flex flex-wrap gap-2 text-xs" style={{ color: 'var(--muted)' }}>
                                {detail!.summary.schedule.map((it) => {
                                  const done = detail!.summary.paid >= it.cumulativeAmount - 0.005
                                  return (
                                    <span key={it.id} className="rounded-full border px-2.5 py-1" style={{ borderColor: done ? 'var(--ok)' : 'var(--border)', color: done ? 'var(--ok)' : 'var(--ink)', background: 'var(--surface)' }}>
                                      {done ? '✓ ' : ''}{it.label || 'Rata'}: {zl(it.amount, r.currency)} {it.atRegistration ? 'przy rejestracji' : `do ${plDate(it.dueDate)}`}
                                    </span>
                                  )
                                })}
                              </div>
                            )}
                            {/* Historia wpłat */}
                            {detail === null ? (
                              <p className="text-xs" style={{ color: 'var(--faint)' }}>Ładowanie wpłat…</p>
                            ) : detail.payments.filter((p) => p.status === 'PAID' || p.status === 'FAILED' || p.status === 'REFUNDED').length === 0 ? (
                              <p className="text-xs" style={{ color: 'var(--faint)' }}>Brak zaksięgowanych wpłat.</p>
                            ) : (
                              <div className="flex flex-col gap-1">
                                {detail.payments.filter((p) => p.status === 'PAID' || p.status === 'FAILED' || p.status === 'REFUNDED').map((p) => (
                                  <Fragment key={p.id}>
                                  <div className="flex items-center gap-3 text-sm flex-wrap" style={{ color: p.status === 'PAID' ? 'var(--ink)' : 'var(--faint)', textDecoration: p.status === 'PAID' ? undefined : 'line-through' }}>
                                    <span style={{ width: 86 }}>{plDate(p.paidAt)}</span>
                                    <strong style={{ width: 80 }}>{zl(p.amount, p.currency || r.currency)}</strong>
                                    <span className="text-xs" style={{ color: 'var(--muted)' }}>
                                      {operatorOf(p) ? (
                                        <>online ({operatorOf(p)}){p.title ? ` · ${p.title}` : ''}</>
                                      ) : (
                                        <>{methodLabel(p.method)} · {p.provider === 'bank-import' ? 'z wyciągu' : p.provider === 'panel' ? 'wpis ręczny' : p.provider === 'manual' ? 'oznaczone jako opłacone' : p.provider}</>
                                      )}
                                      {p.note ? ` · ${p.note}` : ''}{p.by ? ` · ${p.by}` : ''}
                                    </span>
                                    {/* Wpłaty online (Tpay, Stripe): znacznik transakcji testowej, rozbieżności kwoty, waluty, sporu i zwrotu. Bez „cofnij” — wpłatę online się zwraca („Zwróć”). */}
                                    {!!operatorOf(p) && p.testMode && (
                                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded" title="Transakcja testowa — pieniądze nie wpłynęły" style={{ background: 'var(--err-soft)', color: 'var(--err)', display: 'inline-block', textDecoration: 'none' }}>TEST</span>
                                    )}
                                    {!!operatorOf(p) && p.mismatch && (
                                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded" title="Wpłacona kwota różni się od kwoty, na którą utworzono płatność" style={{ background: 'var(--warn-soft)', color: 'var(--warn)', display: 'inline-block', textDecoration: 'none' }}>
                                        INNA KWOTA{typeof p.expected === 'number' ? ` (oczekiwano ${zl(p.expected, r.currency)})` : ''}
                                      </span>
                                    )}
                                    {p.currencyMismatch && p.status !== 'FAILED' && (
                                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded" title="Wpłata przyszła w walucie innej niż obecna waluta zgłoszenia — NIE liczy się do „Wpłacono”. Zalecenie: zwróć ją i poproś o wpłatę w walucie zgłoszenia." style={{ background: 'var(--err-soft)', color: 'var(--err)', display: 'inline-block', textDecoration: 'none' }}>WALUTA INNA NIŻ ZGŁOSZENIA</span>
                                    )}
                                    {p.dispute && (
                                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded" title="Spór (chargeback) w Stripe — szczegóły i odpowiedź: panel Stripe ▸ Disputes. System nie zmienia „Wpłacono” ani statusu zgłoszenia." style={{ background: p.dispute.status === 'won' ? 'var(--ok-soft)' : 'var(--err-soft)', color: p.dispute.status === 'won' ? 'var(--ok)' : 'var(--err)', display: 'inline-block', textDecoration: 'none' }}>{disputeLabel(p.dispute)}</span>
                                    )}
                                    {p.status === 'REFUNDED' && (
                                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded" style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--muted)', display: 'inline-block', textDecoration: 'none' }}>ZWRÓCONO</span>
                                    )}
                                    {p.status === 'PAID' && p.refundState === 'PARTIAL' && (
                                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded" title={`Z tej wpłaty zostało ${zl(p.netAmount ?? 0, p.currency || r.currency)}`} style={{ background: 'var(--warn-soft)', color: 'var(--warn)', display: 'inline-block' }}>
                                        ZWRÓCONO CZĘŚCIOWO · {zl(p.refundedAmount ?? 0, p.currency || r.currency)}
                                      </span>
                                    )}
                                    {p.status === 'PAID' && p.refundInFlight && (
                                      <span className="text-[10px] font-bold px-1.5 py-0.5 rounded" style={{ background: 'var(--err-soft)', color: 'var(--err)', display: 'inline-block' }}>ZWROT DO WYJAŚNIENIA</span>
                                    )}
                                    {!!operatorOf(p) && p.status === 'PAID' && (p.refundable ?? 0) > 0 && (
                                      <button type="button" onClick={() => openRefund(p, r)} className="inline-flex items-center gap-1 text-xs ml-auto rounded-[8px] border px-2 py-1" style={{ background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--ink)', cursor: 'pointer' }}>
                                        <RotateCcw size={12} /> Zwróć
                                      </button>
                                    )}
                                    {/* Sprzątanie po testach: tylko wpłata online (Tpay / Stripe) ze znacznikiem TEST (serwer sprawdza to samo). */}
                                    {!!operatorOf(p) && p.testMode && !p.refundInFlight && (
                                      <button
                                        type="button"
                                        onClick={() => { setDeleteTestErr(null); setDeleteTestOf({ payment: p, guest: `${r.contact.firstName} ${r.contact.lastName}`.trim() }) }}
                                        className={`inline-flex items-center gap-1 text-xs rounded-[8px] border px-2 py-1${p.status === 'PAID' && (p.refundable ?? 0) > 0 ? '' : ' ml-auto'}`}
                                        style={{ background: 'var(--surface)', borderColor: 'var(--err)', color: 'var(--err)', cursor: 'pointer', textDecoration: 'none' }}
                                      >
                                        <Trash2 size={12} /> Usuń wpłatę testową
                                      </button>
                                    )}
                                    {p.status === 'PAID' && (p.provider === 'panel' || p.provider === 'bank-import') && (
                                      <button type="button" onClick={() => { void handleVoid(p.id) }} className="inline-flex items-center gap-1 text-xs ml-auto" style={{ background: 'none', border: 'none', color: 'var(--muted)', cursor: 'pointer' }}>
                                        <Undo2 size={12} /> cofnij
                                      </button>
                                    )}
                                  </div>
                                  {/* Stripe: prowizja i netto (waluta rozliczenia salda Stripe), kurs przy wpłacie w innej walucie */}
                                  {p.provider === 'stripe' && p.fee && p.status !== 'FAILED' && (
                                    <div className="flex items-center gap-3 text-xs flex-wrap" style={{ color: 'var(--muted)', paddingLeft: 16 }}>
                                      {p.fee.pending ? (
                                        <span>Prowizja: czeka na dane Stripe</span>
                                      ) : (
                                        <span title={p.fee.details.length ? p.fee.details.map((d) => `${d.type}: ${zl(d.amount, d.currency || p.fee?.settlementCurrency)}`).join(' · ') : undefined}>
                                          {p.fee.settlementCurrency && p.fee.settlementCurrency !== curOf(p) && p.fee.settled !== null
                                            ? `Wpłata ${zl(p.amount, p.currency)} → rozliczono ${zl(p.fee.settled, p.fee.settlementCurrency)}${p.fee.exchangeRate ? ` (kurs ${p.fee.exchangeRate.toFixed(4).replace('.', ',')})` : ''} · `
                                            : ''}
                                          Prowizja Stripe: {zl(p.fee.fee ?? 0, p.fee.settlementCurrency)}{feePct(p.fee.fee, p.fee.settled)} · {p.fee.movements > 1 ? 'Netto po zwrotach' : 'Netto'}: <strong style={{ color: 'var(--ink)' }}>{zl(p.fee.net ?? 0, p.fee.settlementCurrency)}</strong>
                                        </span>
                                      )}
                                      <button type="button" disabled={feeBusyId === p.id} onClick={() => { void handleRefreshFee(p) }} className="inline-flex items-center gap-1 rounded-[8px] border px-2 py-0.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--ink)', cursor: 'pointer', textDecoration: 'none' }}>
                                        <RefreshCw size={11} /> {feeBusyId === p.id ? 'Sprawdzam…' : 'Odśwież prowizję'}
                                      </button>
                                    </div>
                                  )}
                                  {/* Zwroty tej wpłaty: data, kwota, stan, powód, kto zlecił */}
                                  {(p.refunds ?? []).map((f) => (
                                    <div key={f.id} className="flex items-center gap-3 text-xs flex-wrap" style={{ color: f.status === 'FAILED' ? 'var(--faint)' : 'var(--muted)', paddingLeft: 16 }}>
                                      <span style={{ width: 118 }}>↳ {plDateTime(f.createdAt)}</span>
                                      <strong style={{ width: 80, color: f.status === 'DONE' ? 'var(--ink)' : undefined, textDecoration: f.status === 'FAILED' ? 'line-through' : undefined }}>−{zl(f.amount, p.currency || r.currency)}</strong>
                                      <span style={isUnresolved(f) ? { color: 'var(--err)', fontWeight: 700 } : undefined}>
                                        zwrot {isUnresolved(f) ? REFUND_STATUS.UNCERTAIN : REFUND_STATUS[f.status] ?? f.status}
                                        {f.status === 'DONE' && f.operatorStatus === 'pending' ? ' — oczekuje na środki na saldzie Stripe' : ''}
                                      </span>
                                      <span>
                                        {f.source === 'tpay-notification' ? 'zgłoszony przez Tpay (panel Tpay)' : f.source === 'stripe-webhook' ? 'zlecony w panelu Stripe' : f.by ? `zlecił(a) ${f.by}` : 'z panelu'}
                                        {f.reason ? ` · powód: ${f.reason}` : ''}
                                      </span>
                                      {isUnresolved(f) && (
                                        <span className="inline-flex items-center gap-2">
                                          {p.provider === 'stripe' && (
                                            <button type="button" onClick={() => { void handleCheckInStripe(f) }} className="rounded-[8px] border px-2 py-0.5 font-semibold" style={{ background: 'var(--surface)', borderColor: 'var(--brand)', color: 'var(--brand)', cursor: 'pointer' }}>Sprawdź w Stripe</button>
                                          )}
                                          <button type="button" onClick={() => { void handleResolve(f, 'done', p) }} className="rounded-[8px] border px-2 py-0.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--ink)', cursor: 'pointer' }}>w {operatorOf(p) || 'Tpay'} jest — oznacz wykonany</button>
                                          <button type="button" onClick={() => { void handleResolve(f, 'failed', p) }} className="rounded-[8px] border px-2 py-0.5" style={{ background: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--ink)', cursor: 'pointer' }}>w {operatorOf(p) || 'Tpay'} nie ma — oznacz niewykonany</button>
                                        </span>
                                      )}
                                    </div>
                                  ))}
                                  </Fragment>
                                ))}
                              </div>
                            )}
                            {/* Nowa wpłata */}
                            {!paid && (
                              <div className="flex items-center gap-2 flex-wrap">
                                <input value={payAmount} onChange={(e) => setPayAmount(e.target.value.replace(/[^\d.,]/g, ''))} inputMode="decimal" placeholder={`kwota (${curOf(r)})`} title={`Kwota w walucie zgłoszenia: ${curOf(r)}`} aria-label="Kwota wpłaty" className="rounded-[10px] border px-3 py-2 text-sm" style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)', width: 110 }} />
                                <input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} aria-label="Data wpłaty" className="rounded-[10px] border px-3 py-2 text-sm" style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)' }} />
                                <select value={payMethod} onChange={(e) => setPayMethod(e.target.value as 'BANK_TRANSFER' | 'CASH' | 'ONLINE')} aria-label="Metoda" className="rounded-[10px] border px-3 py-2 text-sm" style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)' }}>
                                  <option value="BANK_TRANSFER">Przelew</option>
                                  <option value="CASH">Gotówka</option>
                                  <option value="ONLINE">Online</option>
                                </select>
                                <input value={payNote} onChange={(e) => setPayNote(e.target.value)} placeholder="notatka (opcjonalnie)" aria-label="Notatka" className="rounded-[10px] border px-3 py-2 text-sm flex-1" style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)', minWidth: 160 }} />
                                <Button size="sm" variant="default" disabled={busyId === r.id} onClick={() => { void handleAddPayment(r) }}>
                                  <Plus size={14} /> Zaksięguj wpłatę
                                </Button>
                              </div>
                            )}
                          </div>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <p className="text-xs flex items-center gap-1.5" style={{ color: 'var(--faint)' }}>
        <Wallet size={13} /> „Wpłacone" to suma zaksięgowanych wpłat (także częściowych) pomniejszona o zwroty. „Oznacz opłacone" księguje brakującą resztę.
      </p>

      {/* Okno potwierdzenia: trwałe usunięcie wpłaty testowej */}
      {deleteTestOf && (
        <ConfirmDialog
          title="Usunąć wpłatę testową?"
          confirmLabel="Usuń wpłatę testową"
          tone="danger"
          busy={deleteTestBusy}
          busyLabel="Usuwam…"
          error={deleteTestErr}
          onConfirm={() => { void handleDeleteTest() }}
          onClose={() => setDeleteTestOf(null)}
        >
          <p>
            <strong>{deleteTestOf.guest}</strong> · wpłata {zl(deleteTestOf.payment.amount, deleteTestOf.payment.currency)} z {plDate(deleteTestOf.payment.paidAt)}
            {deleteTestOf.payment.title ? ` · ${deleteTestOf.payment.title}` : ''} · znacznik TEST
          </p>
          <p className="px-3 py-2.5 rounded-[10px]" style={{ background: 'var(--err-soft)', border: '1px solid var(--err)' }}>
            Operacja jest <strong>trwała i nieodwracalna</strong>: wpłata znika z historii razem z próbą płatności online i jej zwrotami{(deleteTestOf.payment.refunds ?? []).length > 0 ? ` (${(deleteTestOf.payment.refunds ?? []).length})` : ''}. To nie jest zwrot — do Tpay nic nie jest wysyłane.
          </p>
          <ul className="list-disc pl-5 flex flex-col gap-1">
            <li>„Wpłacono” i status zgłoszenia zostaną przeliczone: jeśli bez tej wpłaty brakuje zadatku (albo całości, gdy event nie ma harmonogramu), zgłoszenie wróci z „Potwierdzone” do „Oczekuje na wpłatę”.</li>
            <li>Serwer usunie wyłącznie wpłatę testową online (Tpay albo Stripe). Prawdziwej wpłaty tym przyciskiem usunąć się nie da.</li>
          </ul>
        </ConfirmDialog>
      )}

      {/* Okno potwierdzenia zwrotu wpłaty online (Tpay / Stripe) — kwoty w walucie wpłaty */}
      {refundOf && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="refund-title"
          className="fixed inset-0 flex items-center justify-center p-4"
          style={{ background: 'rgba(0,0,0,0.45)', zIndex: 60 }}
          onClick={(e) => { if (e.target === e.currentTarget && !refundBusy) setRefundOf(null) }}
        >
          <form
            className="rounded-[15px] border p-5 flex flex-col gap-3 w-full"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)', maxWidth: 460, boxShadow: '0 12px 40px rgba(0,0,0,0.25)' }}
            onSubmit={(e) => { e.preventDefault(); void handleRefund() }}
          >
            <h3 id="refund-title" className="text-base font-semibold" style={{ color: 'var(--ink)' }}>Zwrot wpłaty {refundOp}</h3>
            <p className="text-sm" style={{ color: 'var(--muted)' }}>
              {refundOf.guest} · wpłata {zl(refundOf.payment.amount, refundCur)} z {plDate(refundOf.payment.paidAt)}
              {refundOf.payment.title ? ` · ${refundOf.payment.title}` : ''}
              {(refundOf.payment.refundedAmount ?? 0) > 0 ? ` · zwrócono już ${zl(refundOf.payment.refundedAmount ?? 0, refundCur)}` : ''}
            </p>
            <div className="flex items-start gap-2 text-sm px-3 py-2.5 rounded-[10px]" style={{ background: 'var(--err-soft)', color: 'var(--err)', border: '1px solid var(--err)' }}>
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{refundOp === 'Stripe'
                ? 'Zwrot wraca na kartę gościa przez Stripe i nie da się go cofnąć. Prowizja Stripe z pierwotnej płatności NIE jest oddawana.'
                : 'Zwrot zleca prawdziwy przelew zwrotny przez Tpay i nie da się go cofnąć.'}</span>
            </div>
            {refundOf.payment.testMode && (
              <p className="text-sm px-3 py-2.5 rounded-[10px]" style={{ background: 'var(--warn-soft)', color: 'var(--ink)', border: '1px solid var(--warn)' }}>
                To transakcja testowa (znacznik TEST) — pieniądze nie wpłynęły, więc zwrot też będzie testowy.
              </p>
            )}
            <label className="flex flex-col gap-1 text-sm" style={{ color: 'var(--ink)' }}>
              Kwota zwrotu ({refundCur === 'PLN' ? 'zł' : refundCur}) — najwyżej {zl(refundMax, refundCur)}
              <input
                value={refundAmount}
                onChange={(e) => { setRefundAmount(e.target.value.replace(/[^\d.,]/g, '')); setRefundErr(null) }}
                inputMode="decimal"
                autoComplete="off"
                aria-invalid={!refundValid}
                className="rounded-[10px] border px-3 py-2 text-sm"
                style={{ borderColor: refundValid ? 'var(--border)' : 'var(--err)', background: 'var(--surface)', color: 'var(--ink)' }}
              />
              {!refundValid && (
                <span className="text-xs" style={{ color: 'var(--err)' }}>Podaj kwotę od {zl(0.01, refundCur)} do {zl(refundMax, refundCur)}, z dokładnością do grosza.</span>
              )}
              {refundValid && Math.round(refundValue * 100) < Math.round(refundMax * 100) && (
                <span className="text-xs" style={{ color: 'var(--muted)' }}>Zwrot częściowy — z wpłaty zostanie {zl(refundMax - refundValue, refundCur)}.</span>
              )}
            </label>
            <label className="flex flex-col gap-1 text-sm" style={{ color: 'var(--ink)' }}>
              Powód (opcjonalnie; widoczny tylko w panelu)
              <input value={refundReason} onChange={(e) => setRefundReason(e.target.value)} maxLength={300} className="rounded-[10px] border px-3 py-2 text-sm" style={{ borderColor: 'var(--border)', background: 'var(--surface)', color: 'var(--ink)' }} />
            </label>
            <label className="flex items-center gap-2 text-sm" style={{ color: 'var(--ink)' }}>
              <input type="checkbox" checked={refundNotify} onChange={(e) => setRefundNotify(e.target.checked)} /> Powiadom gościa mailem („Zwróciliśmy wpłatę”)
            </label>
            {refundErr && <p className="text-sm font-medium" role="alert" style={{ color: 'var(--err)' }}>{refundErr}</p>}
            <div className="flex justify-end gap-2 mt-1">
              <Button type="button" size="sm" variant="outline" disabled={refundBusy} onClick={() => setRefundOf(null)}>Anuluj</Button>
              <Button type="submit" size="sm" variant="default" disabled={refundBusy || !refundValid} style={{ background: 'var(--err)' }}>
                {refundBusy ? 'Zlecam zwrot…' : `Zwróć ${refundValid ? zl(refundValue, refundCur) : ''}`}
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
