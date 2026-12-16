import { Minus, Plus } from 'lucide-react'
import { cn } from '@/shared/lib/cn'

interface QuantityStepperProps {
  value: number
  onChange: (next: number) => void
  label: string
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  className?: string
}

// Controlled and presentational: the parent owns the value and any API calls.
export function QuantityStepper({ value, onChange, label, min = 0, max, step = 1, disabled, className }: QuantityStepperProps) {
  const canDecrease = !disabled && value - step >= min
  const canIncrease = !disabled && (max === undefined || value + step <= max)
  const buttonClass =
    'inline-flex h-9 w-9 items-center justify-center rounded-md border border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-100 disabled:cursor-not-allowed disabled:text-neutral-400 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700'

  return (
    <div role="group" aria-label={label} className={cn('inline-flex items-center gap-2', className)}>
      <button
        type="button"
        aria-label={`Уменьшить: ${label}`}
        disabled={!canDecrease}
        onClick={() => onChange(value - step)}
        className={buttonClass}
      >
        <Minus aria-hidden="true" className="h-4 w-4" />
      </button>
      <output aria-live="polite" className="min-w-12 text-center text-base font-medium tabular-nums text-neutral-900 dark:text-neutral-100">
        {value}
      </output>
      <button
        type="button"
        aria-label={`Увеличить: ${label}`}
        disabled={!canIncrease}
        onClick={() => onChange(value + step)}
        className={buttonClass}
      >
        <Plus aria-hidden="true" className="h-4 w-4" />
      </button>
    </div>
  )
}
