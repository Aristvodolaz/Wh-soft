'use client'

import { useState } from 'react'
import type { Cell, CellLimits } from '@/entities/warehouse/types'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'

const SIZES = [
  { key: 'lengthCm', label: 'Длина, см' },
  { key: 'widthCm', label: 'Ширина, см' },
  { key: 'heightCm', label: 'Высота, см' },
] as const
const LIMITS = [
  { key: 'maxWeight', label: 'Предел веса, кг' },
  { key: 'maxVolume', label: 'Предел объёма, м³' },
] as const
const KEYS = [...SIZES, ...LIMITS].map((f) => f.key)
const muted = 'text-sm text-[color:var(--ds-color-text-secondary)]'
const num = (value: unknown) => Number(value).toLocaleString('ru-RU')

/** "120×80×60 см, до 500 кг: 40", the most frequent first. */
function current(cells: Cell[]): string[] {
  const groups = new Map<string, number>()
  for (const c of cells) {
    const text = [
      c.lengthCm != null && c.widthCm != null && c.heightCm != null
        ? `${[c.lengthCm, c.widthCm, c.heightCm].map(num).join('×')} см`
        : 'размер не указан',
      c.maxWeight != null && `до ${num(c.maxWeight)} кг`,
      c.maxVolume != null && `до ${num(c.maxVolume)} м³`,
    ].filter(Boolean).join(', ')
    groups.set(text, (groups.get(text) ?? 0) + 1)
  }
  return [...groups].sort((a, b) => b[1] - a[1]).map(([text, count]) => `${text}: ${count}`)
}

interface CellLimitsFormProps {
  zoneName: string
  cells: Cell[]
  busy: boolean
  onSave: (limits: CellLimits) => Promise<unknown>
  onClose: () => void
}

export function CellLimitsForm({ zoneName, cells, busy, onSave, onClose }: CellLimitsFormProps) {
  const [codeContains, setCodeContains] = useState('')
  const [error, setError] = useState('')
  const chosen = cells.filter((c) => c.code.includes(codeContains.trim()))
  const now = current(chosen)

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const clear = form.has('clear')
    const typed = KEYS.filter((key) => form.get(key))
    const sizes = SIZES.filter(({ key }) => typed.includes(key)).length
    if (sizes > 0 && sizes < SIZES.length) return setError('Укажите все три размера: длину, ширину и высоту')
    if (!typed.length && !clear) return setError('Укажите размеры или предел')
    setError('')
    try {
      await onSave({
        ...(clear && Object.fromEntries(KEYS.map((key) => [key, null]))),
        ...Object.fromEntries(typed.map((key) => [key, Number(form.get(key))])),
        codeContains: codeContains.trim() || undefined,
      })
      onClose()
    } catch {
      // The hook has shown the reason; the form stays open with the typed values.
    }
  }

  return (
    <Modal open onClose={onClose} title={`Размеры ячеек — ${zoneName}`} size="lg">
      <form onSubmit={submit} className="space-y-4 p-6">
        <p className={muted}>
          Внутренний размер одной ячейки. Товар, который не проходит по размеру, система не даст положить.
          Товар, который уже лежит, останется на месте.
        </p>
        <Input
          name="codeContains" label="Только ячейки, в коде которых есть" placeholder="Все ячейки зоны"
          value={codeContains} maxLength={50} onChange={(e) => setCodeContains(e.target.value)}
        />
        <div className={muted} aria-live="polite">
          <p>{`Изменится ячеек: ${chosen.length}. Сейчас:`}</p>
          <ul className="list-disc pl-5">
            {now.slice(0, 5).map((line) => <li key={line}>{line}</li>)}
            {now.length > 5 && <li>{`и ещё вариантов: ${now.length - 5}`}</li>}
          </ul>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          {SIZES.map(({ key, label }) => (
            <Input key={key} id={`cell-${key}`} name={key} label={label} type="number" min={0.1} max={10_000} step={0.1} />
          ))}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {LIMITS.map(({ key, label }) => (
            <Input key={key} id={`cell-${key}`} name={key} label={label} type="number" min={0} step={0.01} />
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm text-[color:var(--ds-color-text-primary)]">
          <input type="checkbox" name="clear" />
          Убрать размеры и пределы там, где поле пустое
        </label>
        <p className={muted}>Без этой отметки пустое поле ничего не меняет.</p>
        {error && <p role="alert" className="text-sm text-danger-600 dark:text-danger-400">{error}</p>}
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>Отмена</Button>
          <Button write type="submit" loading={busy} disabled={chosen.length === 0}>Сохранить</Button>
        </div>
      </form>
    </Modal>
  )
}
