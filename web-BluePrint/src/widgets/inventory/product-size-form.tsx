'use client'

import type { Product } from '@/entities/inventory/types'
import { useSaveProductSize } from '@/features/inventory/api/use-inventory'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'

const FIELDS = [
  { key: 'length', label: 'Длина, см' },
  { key: 'width', label: 'Ширина, см' },
  { key: 'height', label: 'Высота, см' },
] as const

export function ProductSizeForm({ product, onSaved }: { product: Product; onSaved: (product: Product) => void }) {
  const save = useSaveProductSize()
  const size = product.attributes?.dimensions as Partial<Record<(typeof FIELDS)[number]['key'], number>> | undefined

  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    save.mutate(
      {
        id: product.id,
        weight: Number(form.get('weight')),
        dimensions: {
          length: Number(form.get('length')), width: Number(form.get('width')), height: Number(form.get('height')),
        },
        thisSideUp: form.has('thisSideUp'),
      },
      { onSuccess: onSaved },
    )
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <h3 className="text-sm font-semibold text-[color:var(--ds-color-text-primary)]">Размер и вес единицы</h3>
      <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
        По ним система проверяет, поместится ли товар в ячейку.
      </p>
      <div className="grid grid-cols-2 gap-3">
        {FIELDS.map(({ key, label }) => (
          <Input
            key={key} id={`size-${key}`} name={key} label={label} type="number" required
            min={0.1} max={10_000} step={0.1} defaultValue={size?.[key]}
          />
        ))}
        <Input
          id="size-weight" name="weight" label="Вес, кг" type="number" required
          min={0.001} step={0.001} defaultValue={Number(product.weight) || undefined}
        />
      </div>
      <label className="flex items-center gap-2 text-sm text-[color:var(--ds-color-text-primary)]">
        <input type="checkbox" name="thisSideUp" defaultChecked={product.attributes?.thisSideUp === true} />
        Нельзя класть на бок
      </label>
      <Button write type="submit" size="sm" loading={save.isPending}>Сохранить размер</Button>
    </form>
  )
}
