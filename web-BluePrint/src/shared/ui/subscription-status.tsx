import { Archive, Ban, Clock, Eye, Hourglass, ShieldCheck, TimerOff, type LucideIcon } from 'lucide-react'
import { cn } from '@/shared/lib/cn'

export type SubscriptionState = 'PENDING' | 'TRIAL' | 'ACTIVE' | 'READ_ONLY' | 'EXPIRED' | 'SUSPENDED' | 'ARCHIVED'
type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

// Status is always icon + text; colour only reinforces it.
const states: Record<SubscriptionState, { label: string; Icon: LucideIcon; tone: Tone; message?: string }> = {
  PENDING: { label: 'Ожидает активации', Icon: Hourglass, tone: 'neutral' },
  TRIAL: { label: 'Пробный период', Icon: Clock, tone: 'info' },
  ACTIVE: { label: 'Подписка активна', Icon: ShieldCheck, tone: 'success' },
  READ_ONLY: { label: 'Только чтение', Icon: Eye, tone: 'warning', message: 'Включён режим просмотра: изменение данных недоступно. Просмотр и экспорт работают.' },
  EXPIRED: { label: 'Срок подписки истёк', Icon: TimerOff, tone: 'warning', message: 'Срок подписки или пробного периода истёк. Просмотр и экспорт доступны, изменение данных запрещено.' },
  SUSPENDED: { label: 'Доступ приостановлен', Icon: Ban, tone: 'danger', message: 'Доступ компании приостановлен администратором платформы. Обратитесь в поддержку.' },
  ARCHIVED: { label: 'В архиве', Icon: Archive, tone: 'neutral', message: 'Компания в архиве. Данные сохранены.' },
}

const toneClass: Record<Tone, string> = {
  success: 'bg-[var(--ds-color-status-success-background)] text-[color:var(--ds-color-status-success-text)]',
  warning: 'bg-[var(--ds-color-status-warning-background)] text-[color:var(--ds-color-status-warning-text)]',
  danger: 'bg-[var(--ds-color-status-danger-background)] text-[color:var(--ds-color-status-danger-text)]',
  info: 'bg-[var(--ds-color-status-info-background)] text-[color:var(--ds-color-status-info-text)]',
  neutral: 'bg-[var(--ds-color-surface-muted)] text-[color:var(--ds-color-text-secondary)]',
}

export function SubscriptionStatus({ status, className }: { status: SubscriptionState; className?: string }) {
  const { label, Icon, tone } = states[status]
  return (
    <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium', toneClass[tone], className)}>
      <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      {label}
    </span>
  )
}

interface SubscriptionBannerProps {
  status: SubscriptionState
  /** Days left of the trial; shown only for TRIAL. */
  trialDaysLeft?: number
  /** Optional call to action, e.g. a contact link. */
  action?: React.ReactNode
  className?: string
}

const plural = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? 'день' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'дня' : 'дней')

/** Notice for a non-ACTIVE subscription; renders nothing for ACTIVE, PENDING and TRIAL with plenty of time left. */
export function SubscriptionBanner({ status, trialDaysLeft, action, className }: SubscriptionBannerProps) {
  let { message } = states[status]
  if (status === 'TRIAL') {
    if (trialDaysLeft === undefined || trialDaysLeft > 14) return null
    message = trialDaysLeft <= 0 ? 'Пробный период заканчивается сегодня.' : `Пробный период закончится через ${trialDaysLeft} ${plural(trialDaysLeft)}.`
  }
  if (!message) return null
  const { Icon, tone } = states[status]
  return (
    <div role={status === 'SUSPENDED' ? 'alert' : 'status'} className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-4 py-3 text-sm', toneClass[tone], className)}>
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
      <span className="font-medium">{states[status].label}.</span>
      <span className="flex-1">{message}</span>
      {action}
    </div>
  )
}
