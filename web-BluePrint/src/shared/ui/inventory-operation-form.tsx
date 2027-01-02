'use client'

import { useState, type FormEvent } from 'react'
import { cn } from '@/shared/lib/cn'
import { Button } from './button'
import { ErrorState } from './error-state'
import { QuantityInput } from './quantity-input'
import { Select } from './select'
import { Input } from './input'

export interface InventoryOperationValues {
  quantity: number
  locationId: string
  note: string
}

interface InventoryOperationFormProps {
  /** Heading and submit label, for example "Приёмка". */
  title: string
  submitLabel: string
  product: { name: string; sku: string; unit?: string }
  locations: { value: string; label: string }[]
  /** Upper bound supplied by the caller. The server stays the authority for inventory rules. */
  maxQuantity?: number
  initialQuantity?: number
  loading?: boolean
  /** Failure message returned by the caller's request. */
  error?: string
  onSubmit: (values: InventoryOperationValues) => void | Promise<void>
  className?: string
}

// Presentational form: validates only that the input is complete. It makes no inventory decisions and calls no API.
export function InventoryOperationForm({ title, submitLabel, product, locations, maxQuantity, initialQuantity = 1, loading, error, onSubmit, className }: InventoryOperationFormProps) {
  const [quantity, setQuantity] = useState<number | null>(initialQuantity)
  const [locationId, setLocationId] = useState('')
  const [note, setNote] = useState('')
  const [touched, setTouched] = useState(false)

  const quantityError =
    quantity === null || quantity <= 0
      ? 'Укажите количество больше нуля'
      : maxQuantity !== undefined && quantity > maxQuantity
        ? `Не больше ${maxQuantity}`
        : undefined
  const locationError = locationId ? undefined : 'Выберите ячейку'

  const submit = (e: FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (quantityError || locationError || quantity === null) return
    void onSubmit({ quantity, locationId, note: note.trim() })
  }

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-busy={loading || undefined}
      aria-label={title}
      className={cn('flex flex-col gap-4 rounded-[var(--ds-component-card-radius)] border border-[color:var(--ds-color-border-default)] bg-[var(--ds-color-surface-default)] p-[var(--ds-component-card-padding)]', className)}
    >
      <div>
        <h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">{title}</h2>
        <p className="text-sm text-[color:var(--ds-color-text-secondary)]">{product.name} · {product.sku}</p>
      </div>
      <QuantityInput label="Количество" value={quantity} onChange={setQuantity} min={0} max={maxQuantity} unit={product.unit} disabled={loading} error={touched ? quantityError : undefined} />
      <Select label="Ячейка" placeholder="Выберите ячейку" value={locationId} onChange={(e) => setLocationId(e.target.value)} disabled={loading} error={touched ? locationError : undefined}>
        {locations.map((l) => (
          <option key={l.value} value={l.value}>{l.label}</option>
        ))}
      </Select>
      <Input label="Комментарий" value={note} onChange={(e) => setNote(e.target.value)} disabled={loading} />
      {error && <ErrorState className="py-2" title="Операция не выполнена" description={error} />}
      <Button write type="submit" loading={loading} size="lg">{submitLabel}</Button>
    </form>
  )
}
