import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { UserPlus, Users, BedDouble, CreditCard } from 'lucide-react'
import CashAmountBox from './CashAmountBox'
import LeaderDepositBox from './LeaderDepositBox'
import { Link } from 'react-router-dom'
import { formatMoney } from '@icpe/shared'
import type { RegistrationStatus } from '@icpe/shared'

interface Props {
  paymentMethod: 'online' | 'transfer' | 'cash' | 'leader' | null
  email: string
  total: number
  currency?: 'PLN' | 'EUR' | 'USD'
  regNumber?: string
  status?: RegistrationStatus
  onBack: () => void
  onCreateAccount?: () => Promise<void>
  /** Link do strony „Zaproś gościa" — tylko gdy event ma włączoną tę ścieżkę. */
  guestInviteHref?: string
  /** Strona zgłoszenia (zmiana / domówienie noclegu) — gdy event oferuje noclegi. */
  manageHref?: string
  /** % zaliczki u lidera (metoda „leader”). */
  leaderDepositPct?: number
  /** Harmonogram wpłat: kwota wymagana teraz (zadatek); brak = cała kwota. */
  payNow?: number
  /**
   * Płatność online (Tpay) dla zapisanego już zgłoszenia: `redirecting` = trwa przekierowanie,
   * `failed` = nie udało się utworzyć płatności → przycisk „Zapłać online” (ponawia samą płatność,
   * zgłoszenie NIE jest wysyłane drugi raz).
   */
  onlinePay?: { state: 'redirecting' | 'failed' | 'idle'; onPay: () => void; busy: boolean }
  /** Strona zgłoszenia z wpłatami (`/z/:token`). */
  paymentsHref?: string
  /** dostawca płatności online wybrany przez gościa (nazwa operatora przy przekierowaniu) */
  onlineProvider?: 'tpay' | 'stripe' | null
}

export default function SuccessScreen({ paymentMethod, email, total, currency, regNumber, status, onBack, onCreateAccount, guestInviteHref, manageHref, leaderDepositPct, payNow, onlinePay, paymentsHref, onlineProvider }: Props) {
  const { t, i18n } = useTranslation()
  const [acct, setAcct] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')

  const isPaid = status ? status === 'CONFIRMED' : paymentMethod === 'online'
  // Gotówka na miejscu — nie prosimy o przelew.
  const isCash = paymentMethod === 'cash'
  const isLeader = paymentMethod === 'leader'
  // Wybrano płatność online, a wpłaty jeszcze nie ma (przekierowanie w toku albo się nie udało).
  const isOnlinePending = paymentMethod === 'online' && !isPaid
  const displayReg = regNumber ?? '—'

  async function handleAccount() {
    if (!onCreateAccount || acct === 'loading' || acct === 'done') return
    setAcct('loading')
    try {
      await onCreateAccount()
      setAcct('done')
    } catch {
      setAcct('error')
    }
  }

  return (
    <div
      className="flex flex-col items-center px-[22px] py-10 gap-6 min-h-screen"
      style={{ background: 'var(--bg)' }}
    >
      {/* Check circle */}
      <div
        className="flex items-center justify-center rounded-full"
        style={{
          width: 72,
          height: 72,
          background: 'var(--ok-soft)',
        }}
      >
        <svg width="32" height="32" viewBox="0 0 32 32" fill="none">
          <path
            d="M6 16L13 23L26 10"
            stroke="var(--ok)"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>

      {/* Title */}
      <h2
        className="font-serif text-center"
        style={{ fontSize: 28, fontWeight: 600, color: 'var(--ink)' }}
      >
        {isPaid ? t('success.paid_title') : isOnlinePending ? t('success.online_title') : t('success.transfer_title')}
      </h2>

      {/* Message */}
      <p className="text-sm text-center leading-relaxed" style={{ color: 'var(--muted)' }}>
        {isPaid ? t('success.paid_msg') : isOnlinePending ? t('success.online_msg') : isLeader ? t('success.leader_msg') : isCash ? t('success.cash_msg') : t('success.transfer_msg')}
      </p>

      {/* Płatność online: przekierowanie albo przycisk ponowienia samej płatności */}
      {isOnlinePending && onlinePay && (
        <div className="w-full flex flex-col gap-2 rounded-[15px] px-4 py-4" style={{ background: 'var(--brand-soft)', border: '1.5px solid var(--brand)' }}>
          {onlinePay.state === 'failed' && (
            <p className="text-sm text-center" role="alert" style={{ color: 'var(--err)' }}>{t('success.online_error')}</p>
          )}
          <button
            onClick={onlinePay.onPay}
            disabled={onlinePay.busy || onlinePay.state === 'redirecting'}
            className="w-full flex items-center justify-center gap-2 text-white text-sm font-semibold rounded-[14px] py-3.5 transition-all duration-150 active:scale-[0.98] disabled:opacity-60"
            style={{ background: 'var(--accent)', border: 'none', cursor: 'pointer' }}
          >
            <CreditCard size={16} />
            {onlinePay.busy || onlinePay.state === 'redirecting'
              ? onlineProvider === 'stripe' ? t('success.online_redirecting_to', { operator: 'Stripe' }) : t('success.online_redirecting')
              : onlineProvider === 'stripe' ? t('pay.method.card') : t('success.online_cta')}
          </button>
          <p className="text-xs text-center" style={{ color: 'var(--muted)' }}>{onlineProvider === 'stripe' ? t('pay.method.card_hint') : t('payment_method.online_tags')}</p>
        </div>
      )}

      {/* Gotówka: kwota, którą trzeba mieć przy sobie (też w mailu z potwierdzeniem) */}
      {isCash && !isPaid && <CashAmountBox total={total} currency={currency} />}
      {isLeader && !isPaid && <LeaderDepositBox total={total} currency={currency} pct={leaderDepositPct} />}

      {/* Registration card */}
      <div
        className="w-full rounded-[15px] p-5 flex flex-col gap-4"
        style={{ border: '1px solid var(--border)', background: 'var(--surface)' }}
      >
        {/* Reg number */}
        <div className="flex items-center justify-between">
          <span className="text-xs" style={{ color: 'var(--muted)' }}>
            {t('success.reg_number')}
          </span>
          <span
            className="text-sm font-semibold font-mono"
            style={{ color: 'var(--ink)' }}
          >
            {displayReg}
          </span>
        </div>

        {/* Status */}
        <div className="flex items-center justify-between">
          <span className="text-xs" style={{ color: 'var(--muted)' }}>
            {t('success.status')}
          </span>
          <span
            className="text-xs font-semibold px-2.5 py-1 rounded-full"
            style={
              isPaid
                ? { background: 'var(--ok-soft)', color: 'var(--ok)' }
                : { background: 'var(--warn-soft)', color: 'var(--warn)' }
            }
          >
            {isPaid ? t('success.status_paid') : isOnlinePending ? t('success.status_online') : isLeader ? t('success.status_leader') : isCash ? t('success.status_cash') : t('success.status_pending')}
          </span>
        </div>

        {/* Amount */}
        <div className="flex items-center justify-between">
          <span className="text-xs" style={{ color: 'var(--muted)' }}>
            {t('success.amount')}
          </span>
          <span className="text-sm font-semibold" style={{ color: 'var(--ink)' }}>
            {formatMoney(total, currency, i18n.language)}
          </span>
        </div>

        {/* Zadatek do wpłaty teraz (event z harmonogramem wpłat) */}
        {typeof payNow === 'number' && payNow > 0 && payNow < total && (
          <div className="flex items-center justify-between">
            <span className="text-xs" style={{ color: 'var(--muted)' }}>
              {t('success.pay_now')}
            </span>
            <span className="text-sm font-semibold" style={{ color: 'var(--brand)' }}>
              {formatMoney(payNow, currency, i18n.language)}
            </span>
          </div>
        )}
      </div>

      {/* Email note */}
      <p className="text-xs text-center" style={{ color: 'var(--muted)' }}>
        {t('success.email_sent', { email })}
      </p>

      {/* Strona zgłoszenia: harmonogram i wpłaty (ten sam link jest w mailu) */}
      {paymentsHref && total > 0 && (
        <Link to={paymentsHref} className="text-sm font-semibold underline" style={{ color: 'var(--brand)' }}>
          {t('success.payments_link')}
        </Link>
      )}

      {/* Zmiana / domówienie noclegu później — ten sam link jest w mailu */}
      {manageHref && (
        <div className="w-full flex flex-col items-center gap-2 rounded-[15px] px-4 py-4" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
          <p className="text-sm font-semibold text-center" style={{ color: 'var(--ink)' }}>{t('manage.success_q')}</p>
          <p className="text-xs text-center" style={{ color: 'var(--muted)' }}>{t('manage.success_desc')}</p>
          <Link
            to={manageHref}
            className="w-full flex items-center justify-center gap-2 text-sm font-semibold rounded-[12px] py-3 no-underline"
            style={{ background: 'var(--brand-soft)', color: 'var(--brand)', border: '1px solid var(--brand)' }}
          >
            <BedDouble size={16} /> {t('manage.success_cta')}
          </Link>
        </div>
      )}

      {/* Zaproś gościa — ten sam link jest też w mailu z potwierdzeniem */}
      {guestInviteHref && (
        <div className="w-full flex flex-col items-center gap-2 rounded-[15px] px-4 py-4" style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}>
          <p className="text-sm font-semibold text-center" style={{ color: 'var(--ink)' }}>{t('success.guest_q')}</p>
          <p className="text-xs text-center" style={{ color: 'var(--muted)' }}>
            {t('success.guest_desc')}
          </p>
          <Link
            to={guestInviteHref}
            className="w-full flex items-center justify-center gap-2 text-sm font-semibold rounded-[12px] py-3 no-underline"
            style={{ background: 'var(--brand-soft)', color: 'var(--brand)', border: '1px solid var(--brand)' }}
          >
            <Users size={16} /> {t('success.guest_cta')}
          </Link>
        </div>
      )}

      {/* Załóż konto (powtórzone z poprzedniego kroku) */}
      {onCreateAccount && (
        <div className="w-full flex flex-col items-center gap-2 mt-1">
          {acct === 'done' ? (
            <p className="text-sm text-center font-medium" style={{ color: 'var(--ok)' }}>
              {t('success.acct_done')}
            </p>
          ) : (
            <button
              onClick={() => { void handleAccount() }}
              disabled={acct === 'loading'}
              className="w-full text-white text-sm font-semibold rounded-[12px] py-3 transition-all duration-150 active:scale-[0.98] hover:opacity-90 flex items-center justify-center gap-2"
              style={{ background: 'var(--brand)', border: 'none', cursor: 'pointer' }}
            >
              <UserPlus size={16} /> {acct === 'loading' ? t('success.acct_loading') : t('success.acct_cta')}
            </button>
          )}
          {acct === 'error' && (
            <p className="text-xs text-center" style={{ color: 'var(--err)' }}>
              {t('success.acct_error')}
            </p>
          )}
          <p className="text-xs text-center" style={{ color: 'var(--faint)' }}>
            {t('success.acct_desc')}
          </p>
        </div>
      )}

      {/* Back button */}
      <button
        onClick={onBack}
        className="text-sm font-semibold px-6 py-3 rounded-[12px] transition-all duration-150 active:scale-[0.98] hover:opacity-80 mt-2"
        style={{
          border: '1.5px solid var(--border)',
          color: 'var(--ink)',
          background: 'var(--surface)',
          cursor: 'pointer',
        }}
      >
        {t('success.back')}
      </button>
    </div>
  )
}
