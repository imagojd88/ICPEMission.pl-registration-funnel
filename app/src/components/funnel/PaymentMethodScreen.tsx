import { CreditCard, Landmark, Banknote, Users, Smartphone } from 'lucide-react'
import { formatMoney, leaderDepositSplit } from '@icpe/shared'
import { useTranslation } from 'react-i18next'
import type { OnlineProvider, PaymentMethod } from '@icpe/shared'

interface Props {
  selected: 'online' | 'transfer' | 'cash' | 'leader' | null
  onSelect: (method: 'online' | 'transfer' | 'cash' | 'leader') => void
  onContinue: () => void
  onBack: () => void
  availableMethods?: PaymentMethod[]
  /** Gość wybrał wspólnotę z listy ICPE — tylko wtedy pokazujemy zaliczkę u lidera. */
  leaderEligible?: boolean
  leaderDepositPct?: number
  total?: number
  currency?: 'PLN' | 'EUR' | 'USD'
  /**
   * Dostawcy płatności online dla tego gościa, w kolejności wyświetlania (`onlineProvidersFor`).
   * Sam Tpay (albo brak pola) → jedna karta „Płatność online” jak dotąd; z kartą (Stripe) → osobny kafel na dostawcę.
   */
  onlineProviders?: OnlineProvider[]
  /** wybrany dostawca (gdy `selected === 'online'`) */
  onlineProvider?: OnlineProvider | null
  onSelectOnline?: (provider: OnlineProvider) => void
}

interface CardProps {
  id: 'online' | 'transfer' | 'cash' | 'leader'
  icon: typeof CreditCard
  title: string
  tags: string
  selected: boolean
  onSelect: () => void
}

function PaymentCard({ icon: Icon, title, tags, selected, onSelect }: CardProps) {
  const { t } = useTranslation()
  return (
    <button
      onClick={onSelect}
      className="flex flex-col gap-3 rounded-[15px] p-5 text-left w-full transition-all duration-150 active:scale-[0.99]"
      style={{
        border: selected ? '2px solid var(--brand)' : '1.5px solid var(--border)',
        background: selected ? 'var(--brand-soft)' : 'var(--surface)',
        cursor: 'pointer',
      }}
    >
      {/* Icon */}
      <div
        className="flex items-center justify-center rounded-[12px]"
        style={{
          width: 44,
          height: 44,
          background: selected ? 'var(--brand)' : 'var(--surface-2)',
        }}
      >
        <Icon size={22} style={{ color: selected ? 'white' : 'var(--muted)' }} />
      </div>

      {/* Title */}
      <p
        className="text-sm font-semibold"
        style={{ color: selected ? 'var(--brand)' : 'var(--ink)' }}
      >
        {title}
      </p>

      {/* Tags */}
      <p className="text-xs" style={{ color: 'var(--muted)' }}>
        {tags}
      </p>

      {/* Selected indicator */}
      {selected && (
        <div className="flex items-center gap-1.5">
          <div
            className="rounded-full flex items-center justify-center"
            style={{ width: 16, height: 16, background: 'var(--brand)' }}
          >
            <svg width="9" height="7" viewBox="0 0 9 7" fill="none">
              <path
                d="M1 3.5L3.5 6L8 1"
                stroke="white"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </div>
          <span className="text-xs font-medium" style={{ color: 'var(--brand)' }}>
            {t('payment_method.selected')}
          </span>
        </div>
      )}
    </button>
  )
}

export default function PaymentMethodScreen({ selected, onSelect, onContinue, onBack, availableMethods, leaderEligible, leaderDepositPct, total = 0, currency, onlineProviders, onlineProvider, onSelectOnline }: Props) {
  const { t, i18n } = useTranslation()

  // Default: show all methods if not specified
  const enabled = availableMethods && availableMethods.length > 0
    ? availableMethods
    : (['ONLINE', 'BANK_TRANSFER'] as PaymentMethod[])

  const showOnline = enabled.includes('ONLINE')
  // Osobne kafle dostawców tylko, gdy w grze jest karta (Stripe); sam Tpay wygląda jak dotąd.
  const providerCards = !!onlineProviders && onlineProviders.includes('stripe')
  const showTransfer = enabled.includes('BANK_TRANSFER')
  const showCash = enabled.includes('CASH')
  const showLeader = enabled.includes('LEADER_DEPOSIT') && !!leaderEligible
  const split = leaderDepositSplit(total, { leaderDepositPct })
  const money = (n: number) => formatMoney(n, currency, i18n.language)

  return (
    <div className="flex flex-col min-h-screen" style={{ background: 'var(--bg)' }}>
      {/* Header */}
      <div
        className="flex items-center justify-between px-4 py-3 sticky top-0 z-20"
        style={{ background: 'var(--surface)', borderBottom: '1px solid var(--border)' }}
      >
        <button
          onClick={onBack}
          className="text-sm font-medium transition-colors duration-150 hover:opacity-70"
          style={{ color: 'var(--ink)', background: 'none', border: 'none', cursor: 'pointer' }}
        >
          {t('nav.back')}
        </button>
      </div>

      {/* Content */}
      <div className="flex flex-col gap-5 px-[22px] py-6">
        <h2 className="text-lg font-semibold" style={{ color: 'var(--ink)' }}>
          {t('payment_method.title')}
        </h2>

        {/* Payment cards — stacked on mobile, can go side-by-side on wider */}
        <div className="flex flex-col gap-3">
          {showOnline && !providerCards && (
            <PaymentCard
              id="online"
              icon={CreditCard}
              title={t('payment_method.online')}
              tags={t('payment_method.online_tags')}
              selected={selected === 'online'}
              onSelect={() => onSelect('online')}
            />
          )}
          {/* Tpay i / albo karta (Stripe): osobny kafel na dostawcę, w kolejności z `onlineProvidersFor` */}
          {showOnline && providerCards && (onlineProviders ?? []).map((p) => (
            <PaymentCard
              key={p}
              id="online"
              icon={p === 'stripe' ? CreditCard : Smartphone}
              title={p === 'stripe' ? t('pay.method.card') : t('pay.method.tpay')}
              tags={p === 'stripe' ? t('pay.method.card_hint') : t('payment_method.online')}
              selected={selected === 'online' && onlineProvider === p}
              onSelect={() => { onSelect('online'); onSelectOnline?.(p) }}
            />
          ))}
          {showTransfer && (
            <PaymentCard
              id="transfer"
              icon={Landmark}
              title={t('payment_method.transfer')}
              tags={t('payment_method.transfer_tags')}
              selected={selected === 'transfer'}
              onSelect={() => onSelect('transfer')}
            />
          )}
          {showCash && (
            <PaymentCard
              id="cash"
              icon={Banknote}
              title={t('payment_method.cash', 'Gotówka na miejscu')}
              tags={t('payment_method.cash_tags', 'Zapłać gotówką w dniu przyjazdu')}
              selected={selected === 'cash'}
              onSelect={() => onSelect('cash')}
            />
          )}
          {showLeader && (
            <PaymentCard
              id="leader"
              icon={Users}
              title={t('payment_method.leader')}
              tags={t('payment_method.leader_tags', { deposit: money(split.deposit), rest: money(split.rest), pct: split.pct })}
              selected={selected === 'leader'}
              onSelect={() => onSelect('leader')}
            />
          )}
        </div>

        {/* CTA */}
        <button
          onClick={onContinue}
          disabled={!selected}
          className="w-full text-white text-sm font-semibold rounded-[16px] py-4 transition-all duration-150 active:scale-[0.98] hover:opacity-90 disabled:opacity-40 disabled:pointer-events-none"
          style={{
            background: 'var(--accent)',
            border: 'none',
            cursor: selected ? 'pointer' : 'default',
            marginTop: 4,
          }}
        >
          {t('payment_method.cta')}
        </button>
      </div>
    </div>
  )
}
