import { AlertTriangle, CheckCircle2, XCircle, type LucideIcon } from 'lucide-react'
import { cn } from '@/shared/lib/cn'

export type StockLevelState = 'available' | 'low' | 'out'

const STATE_VIEW: Record<StockLevelState, { label: string; Icon: LucideIcon }> = {
  available: { label: 'В наличии', Icon: CheckCircle2 },
  low: { label: 'Мало', Icon: AlertTriangle },
  out: { label: 'Нет в наличии', Icon: XCircle },
}

// Presentation only: it classifies a quantity against a threshold the caller supplies. It owns no inventory rules.
export function stockLevelState(quantity: number, threshold = 0): StockLevelState {
  if (quantity <= 0) return 'out'
  return quantity <= threshold ? 'low' : 'available'
}

interface StockLevelProps {
  quantity: number
  unit?: string
  /** At or below this quantity the level reads as "low". */
  threshold?: number
  /** When set, a meter bar shows quantity against capacity. */
  capacity?: number
  className?: string
}

export function StockLevel({ quantity, unit = 'шт', threshold, capacity, className }: StockLevelProps) {
  const state = stockLevelState(quantity, threshold)
  const { label, Icon } = STATE_VIEW[state]
  const pct = capacity && capacity > 0 ? Math.min(100, Math.max(0, (quantity / capacity) * 100)) : undefined
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      <span
        className="inline-flex w-fit items-center gap-1 rounded-[var(--ds-component-badge-radius)] px-2 py-0.5 text-xs font-medium tabular-nums"
        style={{ color: `var(--ds-color-inventory-${state}-text)`, background: `var(--ds-color-inventory-${state}-background)` }}
      >
        <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />
        {label}: {quantity} {unit}
      </span>
      {pct !== undefined && (
        <div
          role="meter"
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={capacity}
          aria-valuenow={Math.min(quantity, capacity ?? quantity)}
          className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--ds-color-surface-sunken)]"
        >
          <div className="h-full rounded-full" style={{ width: `${pct}%`, background: `var(--ds-color-inventory-${state}-text)` }} />
        </div>
      )}
    </div>
  )
}
