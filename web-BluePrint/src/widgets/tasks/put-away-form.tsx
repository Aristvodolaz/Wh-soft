'use client'

import { useState } from 'react'
import { MapPin } from 'lucide-react'
import type { Task } from '@/entities/task/types'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { errorMessage } from '@/features/micro/lib/format'
import { useTaskTransition } from '@/features/tasks/api/use-tasks'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'
import { BarcodeScanner } from '@/widgets/inventory/barcode-scanner'

/** Finishes a put-away like the terminal does: the cell by its code, then the same command with the same checks. */
export function PutAwayForm({ task, onClose }: { task: Task; onClose: () => void }) {
  const { complete } = useTaskTransition()
  const [cell, setCell] = useState<{ id: string; code: string } | null>(null)
  const [error, setError] = useState('')
  const [quantity, setQuantity] = useState(String(task.quantity ?? ''))
  const amount = Number(quantity)
  const valid = Number.isInteger(amount) && amount > 0 && (task.quantity == null || amount <= task.quantity)

  const onScan = async (code: string) => {
    setCell(null)
    setError('')
    try {
      const { cellId, cellCode } = await inventoryApi.scan(code, task.warehouseId)
      if (cellId) setCell({ id: cellId, code: cellCode ?? code })
      else setError(`Это не ячейка: ${code}`)
    } catch (err) {
      setError(errorMessage(err))
    }
  }

  return (
    <Modal open onClose={onClose} title="Завершить размещение">
      <div className="space-y-4 p-6">
        <p className="text-sm text-[color:var(--ds-color-text-primary)]">{task.title}</p>
        <BarcodeScanner
          label="Ячейка"
          placeholder="Скан или код, затем Enter"
          autoFocus
          onScan={onScan}
        />
        <p role="status" className="flex items-center gap-1.5 text-sm text-[color:var(--ds-color-text-primary)]">
          {cell ? (
            <><MapPin aria-hidden className="h-4 w-4 shrink-0" /> Выбрана ячейка {cell.code}</>
          ) : (
            !error && 'Ячейка ещё не выбрана'
          )}
        </p>
        {error && <p role="alert" className="text-sm text-[color:var(--ds-color-status-danger-text)]">{error}</p>}
        <Input
          label="Количество"
          type="number"
          min="1"
          max={task.quantity ?? undefined}
          required
          helperText={task.quantity == null ? undefined : `В задании: ${task.quantity}. Если разместить меньше, на остаток появится новое задание.`}
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
        />
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>Отмена</Button>
          <Button
            disabled={!cell || !valid}
            loading={complete.isPending}
            onClick={() => cell && complete.mutate({ id: task.id, cellId: cell.id, quantity: amount }, { onSuccess: onClose })}
          >
            Разместить
          </Button>
        </div>
      </div>
    </Modal>
  )
}
