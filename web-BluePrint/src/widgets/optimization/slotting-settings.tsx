'use client'

import { useState } from 'react'
import type { SlottingSettings as Settings } from '@/features/optimization/api/use-slotting'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'

const GROUPS: Array<{
  title: string
  hint: string
  fields: Array<{ key: keyof Settings; label: string; min: number; max: number; step?: number }>
}> = [
  {
    title: 'Классы по частоте отборов',
    hint: 'A — самые ходовые товары, B — средние, C — остальные.',
    fields: [
      { key: 'abcAPct', label: 'A: первые, % отборов', min: 1, max: 98 },
      { key: 'abcBPct', label: 'A и B вместе, % отборов', min: 2, max: 99 },
    ],
  },
  {
    title: 'Классы по ровности спроса',
    hint: 'Насколько отгрузки по неделям отклоняются от средней. Больше второго порога — класс Z.',
    fields: [
      { key: 'xyzXPct', label: 'X: колебание до, %', min: 1, max: 499 },
      { key: 'xyzYPct', label: 'Y: колебание до, %', min: 2, max: 500 },
    ],
  },
  {
    title: 'Тяжёлый товар',
    hint: 'Выше этого яруса тяжёлый товар не предлагается.',
    fields: [
      { key: 'heavyKg', label: 'Тяжелее, кг за единицу', min: 0.1, max: 10_000, step: 0.1 },
      { key: 'maxHeavyLevel', label: 'Самый высокий ярус', min: 1, max: 50 },
    ],
  },
  {
    title: 'Золотая зона',
    hint: 'Ярусы, до которых легко дотянуться. Соседние ярусы — серебряная зона, остальные — бронзовая.',
    fields: [
      { key: 'goldenFrom', label: 'С яруса', min: 1, max: 50 },
      { key: 'goldenTo', label: 'По ярус', min: 1, max: 50 },
    ],
  },
]

interface SlottingSettingsProps {
  settings: Settings
  canEdit: boolean
  saving: boolean
  onSave: (settings: Settings) => Promise<unknown>
}

export function SlottingSettings({ settings: s, canEdit, saving, onSave }: SlottingSettingsProps) {
  const [editing, setEditing] = useState(false)

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const keys = GROUPS.flatMap((g) => g.fields.map((f) => f.key))
    try {
      await onSave(Object.fromEntries(keys.map((key) => [key, Number(form.get(key))])) as unknown as Settings)
      setEditing(false)
    } catch {
      // The hook has shown the reason; the form stays open with the typed values.
    }
  }

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">Правила размещения</h2>
        {canEdit && <Button write size="sm" variant="secondary" onClick={() => setEditing(true)}>Настроить</Button>}
      </CardHeader>
      <CardContent>
        <ul className="space-y-1 text-sm text-[color:var(--ds-color-text-secondary)]">
          <li>{`Класс A — первые ${s.abcAPct}% отборов, A и B вместе — ${s.abcBPct}%.`}</li>
          <li>{`Спрос ровный (X) при колебании до ${s.xyzXPct}%, средний (Y) — до ${s.xyzYPct}%.`}</li>
          <li>{`Товар тяжелее ${s.heavyKg.toLocaleString('ru-RU')} кг — не выше яруса ${s.maxHeavyLevel}.`}</li>
          <li>{`Золотая зона — ярусы с ${s.goldenFrom} по ${s.goldenTo}.`}</li>
        </ul>
      </CardContent>
      <Modal open={editing} onClose={() => setEditing(false)} title="Правила размещения" size="lg">
        <form onSubmit={submit} className="space-y-5 p-6">
          {GROUPS.map(({ title, hint, fields }) => (
            <fieldset key={title}>
              <legend className="text-sm font-semibold text-[color:var(--ds-color-text-primary)]">{title}</legend>
              <p className="mb-2 text-sm text-[color:var(--ds-color-text-secondary)]">{hint}</p>
              <div className="grid gap-4 sm:grid-cols-2">
                {fields.map(({ key, label, min, max, step = 1 }) => (
                  <Input
                    key={key} id={`slotting-${key}`} name={key} label={label} type="number" required
                    min={min} max={max} step={step} defaultValue={s[key]}
                  />
                ))}
              </div>
            </fieldset>
          ))}
          <div className="flex justify-end gap-3">
            <Button type="button" variant="secondary" onClick={() => setEditing(false)}>Отмена</Button>
            <Button write type="submit" loading={saving}>Сохранить</Button>
          </div>
        </form>
      </Modal>
    </Card>
  )
}
