import { AlertTriangle, Ban, CheckCircle2, Clock, Lock, XCircle, type LucideIcon } from 'lucide-react'
import { cn } from '@/shared/lib/cn'

// Stock states use inventory tokens. Each state shows text and an icon; colour alone never carries meaning.
export type StockState =
  | 'available'
  | 'low'
  | 'out'
  | 'reserved'
  | 'incoming'
  | 'expiring'
  | 'expired'
  | 'damaged'
  | 'blocked'
  | 'discrepancy'

const STATES: Record<StockState, { label: string; Icon: LucideIcon; token: string }> = {
  available: { label: 'В наличии', Icon: CheckCircle2, token: 'available' },
  low: { label: 'Мало', Icon: AlertTriangle, token: 'low' },
  out: { label: 'Нет в наличии', Icon: XCircle, token: 'out' },
  reserved: { label: 'Зарезервировано', Icon: Lock, token: 'reserved' },
  incoming: { label: 'Ожидается', Icon: Clock, token: 'incoming' },
  expiring: { label: 'Срок истекает', Icon: Clock, token: 'expiring' },
  expired: { label: 'Просрочено', Icon: XCircle, token: 'expired' },
  damaged: { label: 'Повреждено', Icon: AlertTriangle, token: 'damaged' },
  blocked: { label: 'Заблокировано', Icon: Ban, token: 'blocked' },
  discrepancy: { label: 'Расхождение', Icon: AlertTriangle, token: 'discrepancy' },
}

interface StockStatusProps {
  state: StockState
  /** Overrides the default Russian label, e.g. to include a quantity. */
  label?: string
  className?: string
}

export function StockStatus({ state, label, className }: StockStatusProps) {
  const { label: defaultLabel, Icon, token } = STATES[state]
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium tabular-nums',
        `text-[var(--ds-color-inventory-${token}-text)]`,
        `bg-[var(--ds-color-inventory-${token}-background)]`,
        className
      )}
    >
      <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
      {label ?? defaultLabel}
    </span>
  )
}
