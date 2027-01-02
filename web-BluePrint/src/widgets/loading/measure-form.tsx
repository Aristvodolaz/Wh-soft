'use client'

import type { ProductMeasure, UnmeasuredProduct } from '@/features/optimization/api/use-loading'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'

interface MeasureFormProps {
  products: UnmeasuredProduct[]
  busy: boolean
  onSave: (measures: ProductMeasure[]) => Promise<unknown>
  onClose: () => void
}

const FIELDS = [
  { key: 'length', label: 'Длина, см' },
  { key: 'width', label: 'Ширина, см' },
  { key: 'height', label: 'Высота, см' },
  { key: 'weight', label: 'Вес, кг' },
] as const

/** The scheme cannot be calculated without the size and weight of one packed unit. */
export function MeasureForm({ products, busy, onSave, onClose }: MeasureFormProps) {
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const value = (productId: string, key: string) => Number(form.get(`${productId}.${key}`))
    try {
      await onSave(
        products.map(({ productId }) => ({
          productId,
          length: value(productId, 'length'),
          width: value(productId, 'width'),
          height: value(productId, 'height'),
          weight: value(productId, 'weight'),
        })),
      )
      onClose()
    } catch {
      // The hook has shown the reason; the form stays open with the typed values.
    }
  }

  return (
    <Modal open onClose={onClose} title="Укажите габариты и вес" size="lg">
      <form onSubmit={submit} className="space-y-4 p-6">
        <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
          Для одной единицы товара в упаковке. Данные сохранятся в карточке товара.
        </p>
        <div className="max-h-96 space-y-4 overflow-y-auto">
          {products.map((p) => (
            <fieldset key={p.productId} className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <legend className="mb-2 text-sm font-medium text-[color:var(--ds-color-text-primary)]">{`${p.name} (${p.sku})`}</legend>
              {FIELDS.map(({ key, label }) => (
                <Input
                  key={key}
                  id={`${p.productId}-${key}`}
                  name={`${p.productId}.${key}`}
                  label={label}
                  type="number"
                  required
                  min={key === 'weight' ? 0.001 : 0.1}
                  step={key === 'weight' ? 0.001 : 0.1}
                  defaultValue={key === 'weight' ? p.weight || undefined : undefined}
                />
              ))}
            </fieldset>
          ))}
        </div>
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>Отмена</Button>
          <Button write type="submit" loading={busy}>Сохранить и рассчитать</Button>
        </div>
      </form>
    </Modal>
  )
}
