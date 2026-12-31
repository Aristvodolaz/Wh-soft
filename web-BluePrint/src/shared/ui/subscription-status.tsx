import { Archive, Ban, Clock, Eye, Hourglass, ShieldCheck, TimerOff, type LucideIcon } from 'lucide-react'
import { cn } from '@/shared/lib/cn'

export type SubscriptionState = 'PENDING' | 'TRIAL' | 'ACTIVE' | 'READ_ONLY' | 'EXPIRED' | 'SUSPENDED' | 'CANCELLED' | 'ARCHIVED'
type Tone = 'success' | 'warning' | 'danger' | 'info' | 'neutral'

// Status is always icon + text; colour only reinforces it.
const states: Record<SubscriptionState, { label: string; Icon: LucideIcon; tone: Tone; message?: string }> = {
  PENDING: { label: 'Ожидает активации', Icon: Hourglass, tone: 'neutral' },
  TRIAL: { label: 'Пробный период', Icon: Clock, tone: 'info' },
  ACTIVE: { label: 'Подписка активна', Icon: ShieldCheck, tone: 'success' },
  READ_ONLY: { label: 'Только чтение', Icon: Eye, tone: 'warning', message: 'Включён режим просмотра: изменение данных недоступно. Просмотр и экспорт работают.' },
  EXPIRED: { label: 'Срок подписки истёк', Icon: TimerOff, tone: 'warning', message: 'Срок подписки или пробного периода истёк. Просмотр и экспорт доступны, изменение данных запрещено.' },
  SUSPENDED: { label: 'Доступ приостановлен', Icon: Ban, tone: 'danger', message: 'Доступ компании приостановлен администратором платформы. Обратитесь в поддержку.' },
  CANCELLED: { label: 'Подписка отменена', Icon: Ban, tone: 'danger', message: 'Доступ компании закрыт. Обратитесь в поддержку.' },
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
  /** Days left of the licence; shown only for ACTIVE. */
  licenseDaysLeft?: number
  /** Optional call to action, e.g. a contact link. */
  action?: React.ReactNode
  className?: string
}

const plural = (n: number) => (n % 10 === 1 && n % 100 !== 11 ? 'день' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'дня' : 'дней')

/** Notice for a limited or soon ending subscription; renders nothing for PENDING, ACTIVE and TRIAL with plenty of time left. */
export function SubscriptionBanner({ status, trialDaysLeft, licenseDaysLeft, action, className }: SubscriptionBannerProps) {
  let { message, Icon, tone } = states[status]
  const daysLeft = status === 'TRIAL' ? trialDaysLeft : status === 'ACTIVE' ? licenseDaysLeft : undefined
  if (daysLeft !== undefined && daysLeft <= 14) {
    const what = status === 'TRIAL' ? 'Пробный период' : 'Срок лицензии'
    message = `${what} ${daysLeft <= 0 ? 'заканчивается сегодня' : `закончится через ${daysLeft} ${plural(daysLeft)}`}. Потом останутся просмотр и экспорт, изменять данные будет нельзя.`
    if (status === 'ACTIVE') [Icon, tone] = [Clock, 'warning']
  }
  if (!message) return null
  return (
    <div role={status === 'SUSPENDED' ? 'alert' : 'status'} className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-4 py-3 text-sm', toneClass[tone], className)}>
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
      <p className="min-w-0 flex-1 basis-48">
        <span className="font-medium">{states[status].label}.</span> {message}
      </p>
      {action}
    </div>
  )
}
