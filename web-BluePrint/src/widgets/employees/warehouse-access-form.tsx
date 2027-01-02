'use client'

import { useState } from 'react'
import type { Warehouse } from '@/entities/warehouse/types'
import { Button } from '@/shared/ui/button'
import { Modal } from '@/shared/ui/modal'

interface WarehouseAccessFormProps {
  name: string
  /** null: every warehouse, including the ones created later. */
  current: string[] | null
  warehouses: Warehouse[]
  busy: boolean
  onSave: (warehouseIds: string[] | null) => void
  onClose: () => void
}

/** Which warehouses a person can open at all. Tasks and shifts are given separately, on the workload page. */
export function WarehouseAccessForm({ name, current, warehouses, busy, onSave, onClose }: WarehouseAccessFormProps) {
  const [all, setAll] = useState(current === null)
  const [picked, setPicked] = useState<string[]>(current ?? [])
  const known = new Set(warehouses.map((w) => w.id))
  const hidden = picked.filter((id) => !known.has(id)).length

  return (
    <Modal open onClose={onClose} title={`Доступ к складам — ${name}`} size="sm">
      <form
        className="space-y-4 p-6 text-sm text-[color:var(--ds-color-text-primary)]"
        onSubmit={(e) => {
          e.preventDefault()
          onSave(all ? null : picked)
        }}
      >
        <fieldset className="space-y-2">
          <legend className="sr-only">Какие склады открыты</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="access" checked={all} onChange={() => setAll(true)} />
            Все склады, включая новые
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="access" checked={!all} onChange={() => setAll(false)} />
            Только выбранные
          </label>
        </fieldset>
        {!all && (
          <fieldset className="max-h-64 space-y-2 overflow-y-auto">
            <legend className="sr-only">Выбранные склады</legend>
            {warehouses.map((w) => (
              <label key={w.id} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={picked.includes(w.id)}
                  onChange={(e) =>
                    setPicked(e.target.checked ? [...picked, w.id] : picked.filter((id) => id !== w.id))
                  }
                />
                {w.name}
              </label>
            ))}
            {hidden > 0 && (
              <p className="text-[color:var(--ds-color-text-secondary)]">
                Ещё складов, которых нет в этом списке: {hidden}. Доступ к ним сохранится.
              </p>
            )}
          </fieldset>
        )}
        <p className="text-[color:var(--ds-color-text-secondary)]">
          Доступ меняется сразу, входить заново не нужно. От закрытых складов сотрудник будет отвязан.
        </p>
        <div className="flex justify-end gap-3">
          <Button variant="secondary" type="button" onClick={onClose}>Отмена</Button>
          <Button write type="submit" disabled={busy || (!all && !picked.length)}>Сохранить</Button>
        </div>
      </form>
    </Modal>
  )
}
