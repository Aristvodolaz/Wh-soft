'use client'

import { Minus, Plus } from 'lucide-react'
import { forwardRef, useId, type ChangeEvent } from 'react'
import { cn } from '@/shared/lib/cn'
import { IconButton } from './icon-button'

interface QuantityInputProps {
  label: string
  /** null means "empty": the field is cleared and the parent decides whether that is valid. */
  value: number | null
  onChange: (next: number | null) => void
  min?: number
  max?: number
  step?: number
  unit?: string
  error?: string
  helperText?: string
  disabled?: boolean
  loading?: boolean
  /** lg gives 48 px targets for handheld use. */
  size?: 'md' | 'lg'
  className?: string
}

const clamp = (n: number, min: number, max?: number) => Math.min(max ?? Infinity, Math.max(min, n))

export const QuantityInput = forwardRef<HTMLInputElement, QuantityInputProps>(function QuantityInput(
  { label, value, onChange, min = 0, max, step = 1, unit, error, helperText, disabled, loading, size = 'md', className },
  ref
) {
  const id = useId()
  const busy = disabled || loading
  const describedBy = error ? `${id}-error` : helperText ? `${id}-help` : undefined
  const handle = (e: ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value.trim()
    if (raw === '') return onChange(null)
    const n = Number(raw.replace(',', '.'))
    if (Number.isFinite(n)) onChange(n)
  }
  const h = size === 'lg' ? 'h-12' : 'h-10'
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-sm font-medium text-[color:var(--ds-color-text-primary)]">{label}</label>
      <div className="flex items-center gap-2">
        <IconButton
          label={`Уменьшить: ${label}`}
          variant="secondary"
          size={size}
          icon={<Minus className="h-4 w-4" />}
          disabled={busy || (value ?? min) - step < min}
          onClick={() => onChange(clamp((value ?? min) - step, min, max))}
        />
        <input
          ref={ref}
          id={id}
          type="text"
          inputMode="decimal"
          value={value ?? ''}
          onChange={handle}
          onBlur={() => value !== null && onChange(clamp(value, min, max))}
          disabled={busy}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          aria-busy={loading || undefined}
          className={cn(
            'w-24 rounded-[var(--ds-component-input-radius)] border bg-[var(--ds-color-surface-default)] px-3 text-center text-base tabular-nums',
            'text-[color:var(--ds-color-text-primary)] placeholder:text-[color:var(--ds-color-text-muted)]',
            'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[color:var(--ds-color-focus-ring)]',
            'disabled:cursor-not-allowed disabled:opacity-[var(--ds-opacity-disabled)]',
            error ? 'border-[color:var(--ds-color-status-danger-text)]' : 'border-[color:var(--ds-color-border-strong)]',
            h
          )}
        />
        <IconButton
          label={`Увеличить: ${label}`}
          variant="secondary"
          size={size}
          icon={<Plus className="h-4 w-4" />}
          disabled={busy || (max !== undefined && (value ?? min) + step > max)}
          onClick={() => onChange(clamp((value ?? min) + step, min, max))}
        />
        {unit && <span className="text-sm text-[color:var(--ds-color-text-secondary)]">{unit}</span>}
      </div>
      {error && <p id={`${id}-error`} className="text-xs text-[color:var(--ds-color-status-danger-text)]">{error}</p>}
      {helperText && !error && <p id={`${id}-help`} className="text-xs text-[color:var(--ds-color-text-muted)]">{helperText}</p>}
    </div>
  )
})
