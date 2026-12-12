/**
 * Panel ▸ Płatności: „Eksport dla księgowości (CSV)” — czysta logika bez Reacta, DOM i importów w czasie
 * wykonania (testowalna samym Node). Format jak `registrationsExport.ts`: BOM UTF-8, średnik, CRLF,
 * apostrof przed tekstem wyglądającym jak formuła, liczby z przecinkiem dziesiętnym.
 * Jeden wiersz = jeden ruch (wpłata, zwrot, spór, korekta), także przelewy, gotówka i Tpay
 * (z pustymi kolumnami prowizji). Wypłat (payouts) nie eksportujemy.
 */
import type { LedgerRow } from './api'

export const LEDGER_CSV_HEADER = [
  'Data operacji', 'Godzina', 'Rodzaj', 'Kanał', 'Event', 'Nr zgłoszenia', 'Zgłaszający', 'Kraj', 'Waluta', 'Kwota brutto',
  'Waluta rozliczenia', 'Kwota rozliczona', 'Kurs', 'Prowizja', 'Netto', 'Rozbicie prowizji', 'Dostępne na saldzie od',
  'Id płatności operatora', 'Id zwrotu operatora', 'Id transakcji salda', 'Id wpłaty w systemie', 'Powód zwrotu', 'Zlecił(a)', 'Test', 'Uwagi',
] as const

const KIND_PL: Record<string, string> = {
  payment: 'wpłata', refund: 'zwrot', dispute: 'spór', dispute_reversal: 'cofnięcie sporu', adjustment: 'korekta',
}

const CHANNEL_PL: Record<string, string> = {
  stripe: 'Stripe', tpay: 'Tpay', transfer: 'przelew', 'bank-import': 'przelew z wyciągu', cash: 'gotówka', panel: 'wpis ręczny',
  manual: 'oznaczone jako opłacone', mock: 'online (test)',
}

export function ledgerChannelLabel(channel: string): string {
  return CHANNEL_PL[channel] ?? channel
}

/** Liczba po polsku: przecinek dziesiętny, bez separatora tysięcy; `null` → pusta komórka. */
function num(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return ''
  const p = 10 ** digits
  const v = Math.round(n * p) / p
  return Number.isInteger(v) ? String(v) : v.toFixed(digits).replace(/0+$/, '').replace('.', ',')
}

/** Kwoty zawsze z dokładnością do grosza (dwa miejsca tylko wtedy, gdy są grosze). */
function money(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return ''
  const v = Math.round(n * 100) / 100
  return Number.isInteger(v) ? String(v) : v.toFixed(2).replace('.', ',')
}

/** Dzień i godzina w czasie polskim (Europe/Warsaw), niezależnie od strefy przeglądarki. */
export function warsawDayTime(iso: string | null | undefined): { day: string; time: string } {
  if (!iso) return { day: '', time: '' }
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return { day: '', time: '' }
  const parts = new Intl.DateTimeFormat('pl-PL', {
    timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return { day: `${get('day')}.${get('month')}.${get('year')}`, time: `${get('hour')}:${get('minute')}` }
}

/** Jak w `registrationsExport.csvCell`: tekst wyglądający jak formuła dostaje apostrof; cudzysłowy przy `;`, `"` i nowej linii. */
export function ledgerCsvCell(value: unknown): string {
  let s = value === null || value === undefined ? '' : String(value)
  s = s.replace(/\r\n?/g, '\n')
  const formulaLike = /^[=@\t]/.test(s) || (/^[+-]/.test(s) && !/^[+-]?[\d\s().,-]+$/.test(s))
  if (formulaLike) s = `'${s}`
  return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export interface LedgerCsvOptions {
  /** `YYYY-MM-DD` (czas polski), włącznie; brak = bez ograniczenia */
  from?: string
  to?: string
  /** domyślnie false: transakcje testowe pomijane */
  includeTest?: boolean
}

/** Dzień `DD.MM.RRRR` → `RRRR-MM-DD` do porównań zakresu. */
const isoDay = (day: string) => (day ? `${day.slice(6, 10)}-${day.slice(3, 5)}-${day.slice(0, 2)}` : '')

export function filterLedgerRows(rows: readonly LedgerRow[], opts: LedgerCsvOptions = {}): LedgerRow[] {
  return rows.filter((r) => {
    if (r.test && !opts.includeTest) return false
    const day = isoDay(warsawDayTime(r.at).day)
    if (opts.from && day < opts.from) return false
    if (opts.to && day > opts.to) return false
    return true
  })
}

function ledgerCsvRow(r: LedgerRow): unknown[] {
  const at = warsawDayTime(r.at)
  return [
    at.day,
    at.time,
    KIND_PL[r.kind] ?? r.kind,
    ledgerChannelLabel(r.channel),
    r.event,
    r.registrationId,
    r.guest,
    r.country,
    r.currency,
    money(r.amount),
    r.settlementCurrency ?? '',
    money(r.settled),
    num(r.exchangeRate, 6),
    money(r.fee),
    money(r.net),
    (r.feeDetails ?? []).map((d) => `${d.type}: ${money(d.amount)}${d.currency && d.currency !== r.settlementCurrency ? ` ${d.currency}` : ''}`).join(', '),
    warsawDayTime(r.availableOn).day,
    r.operatorPaymentId ?? '',
    r.operatorRefundId ?? '',
    r.balanceTransactionId ?? '',
    r.paymentId,
    r.reason ?? '',
    r.by ?? '',
    r.test ? 'TAK' : '',
    (r.notes ?? []).join('; '),
  ]
}

export function buildLedgerCsv(rows: readonly LedgerRow[], opts: LedgerCsvOptions = {}): string {
  const lines: unknown[][] = [[...LEDGER_CSV_HEADER], ...filterLedgerRows(rows, opts).map(ledgerCsvRow)]
  return `﻿${lines.map((cells) => cells.map(ledgerCsvCell).join(';')).join('\r\n')}\r\n`
}
