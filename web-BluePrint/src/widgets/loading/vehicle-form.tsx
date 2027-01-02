'use client'

import { useState } from 'react'
import type { Axles, Vehicle, VehicleData } from '@/features/optimization/api/use-loading'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'

interface VehicleFormProps {
  vehicle?: Vehicle
  busy: boolean
  onSave: (data: VehicleData) => Promise<unknown>
  onClose: () => void
}

const SIZES = [
  { key: 'length', label: 'Длина кузова, см', max: 2000 },
  { key: 'width', label: 'Ширина кузова, см', max: 400 },
  { key: 'height', label: 'Высота кузова, см', max: 400 },
  { key: 'maxPayloadKg', label: 'Грузоподъёмность, кг', max: 60000 },
] as const

const AXLES: Array<{ key: keyof Axles; label: string; min?: number }> = [
  { key: 'frontAxleX', label: 'Передняя ось, см' },
  { key: 'rearAxleX', label: 'Задняя ось, см' },
  { key: 'maxFrontAxleKg', label: 'Допустимо на переднюю, кг', min: 1 },
  { key: 'maxRearAxleKg', label: 'Допустимо на заднюю, кг', min: 1 },
  { key: 'tareKg', label: 'Вес пустой машины, кг', min: 0 },
  { key: 'tareCogX', label: 'Центр тяжести пустой, см' },
]

export function VehicleForm({ vehicle, busy, onSave, onClose }: VehicleFormProps) {
  const [withAxles, setWithAxles] = useState(!!vehicle?.axles)

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const text = (key: string) => String(form.get(key) ?? '').trim()
    const axles = Object.fromEntries(
      AXLES.filter(({ key }) => text(key) !== '').map(({ key }) => [key, Number(text(key))]),
    ) as unknown as Axles
    try {
      await onSave({
        name: text('name'),
        plate: text('plate') || undefined,
        length: Number(text('length')),
        width: Number(text('width')),
        height: Number(text('height')),
        maxPayloadKg: Number(text('maxPayloadKg')),
        axles: withAxles ? axles : undefined,
      })
      onClose()
    } catch {
      // The hook has shown the reason; the form stays open with the typed values.
    }
  }

  return (
    <Modal open onClose={onClose} title={vehicle ? 'Изменить машину' : 'Новая машина'} size="lg">
      <form onSubmit={submit} className="space-y-4 p-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <Input name="name" label="Название" required maxLength={100} pattern=".*\S.*" defaultValue={vehicle?.name} />
          <Input name="plate" label="Госномер" maxLength={20} defaultValue={vehicle?.plate ?? ''} />
          {SIZES.map(({ key, label, max }) => (
            <Input key={key} name={key} label={label} type="number" required min={50} max={max} step="0.1" defaultValue={vehicle?.[key]} />
          ))}
        </div>
        <label className="flex items-center gap-2 text-sm text-[color:var(--ds-color-text-primary)]">
          <input type="checkbox" checked={withAxles} onChange={(e) => setWithAxles(e.target.checked)} />
          Проверять нагрузку на оси
        </label>
        {withAxles && (
          <>
            <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
              Расстояния измеряются от передней стенки кузова. Если ось находится перед стенкой, укажите минус.
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              {AXLES.map(({ key, label, min }) => (
                <Input
                  key={key}
                  name={key}
                  label={label}
                  type="number"
                  step="0.1"
                  min={min}
                  required={key === 'frontAxleX' || key === 'rearAxleX'}
                  defaultValue={vehicle?.axles?.[key]}
                />
              ))}
            </div>
          </>
        )}
        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={onClose}>Отмена</Button>
          <Button write type="submit" loading={busy}>Сохранить</Button>
        </div>
      </form>
    </Modal>
  )
}
