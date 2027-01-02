'use client'

import { useState } from 'react'
import { MapPin, Package } from 'lucide-react'
import type { InventoryItem, Product } from '@/entities/inventory/types'
import { TaskType, type Task } from '@/entities/task/types'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { errorMessage } from '@/features/micro/lib/format'
import { useTaskTransition } from '@/features/tasks/api/use-tasks'
import { formatDate } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'
import { Select } from '@/shared/ui/select'
import { BarcodeScanner } from '@/widgets/inventory/barcode-scanner'

const TEXT: Partial<Record<TaskType, { title: string; quantity: string; submit: string }>> = {
  [TaskType.PUT_AWAY]: { title: 'Завершить размещение', quantity: 'Количество', submit: 'Разместить' },
  [TaskType.RECEIVE]: { title: 'Завершить приёмку', quantity: 'Принято', submit: 'Принять' },
  [TaskType.COUNT]: { title: 'Завершить пересчёт', quantity: 'Пересчитано', submit: 'Записать' },
  [TaskType.TRANSFER]: { title: 'Завершить перемещение', quantity: 'Перемещено', submit: 'Переместить' },
  [TaskType.REPLENISH]: { title: 'Завершить пополнение', quantity: 'Перемещено', submit: 'Переместить' },
}

const isMove = (task: Task) => task.type === TaskType.TRANSFER || task.type === TaskType.REPLENISH

/** The server closes such a task without touching the stock, so whoever closes it must know. */
function postsNothing(task: Task): string | null {
  const item = task.metadata?.inventoryItemId
  if (isMove(task) && !(task.quantity && (item || (task.productId && task.toCellId))))
    return 'В задании не указано, какой товар и куда переместить. Остатки не изменятся: переместите товар в разделе «Остатки».'
  if (task.type === TaskType.PICK && !(task.quantity && task.orderId && item))
    return 'В задании не указан товар заказа. Остатки и заказ не изменятся: отбор проведите на экране заказа или на терминале.'
  return null
}

/** Why the server would refuse this task whatever is entered here. */
function cannotFinish(task: Task): string | null {
  // Every box of a planned load is marked on the terminal.
  if (task.type === TaskType.LOAD && task.metadata?.loadingPlan)
    return 'Погрузку по схеме завершают на терминале, отметив каждое место. Если терминал недоступен или схема не читается, отмените задание и рассчитайте погрузку заново.'
  if (isMove(task) && task.quantity && task.metadata?.inventoryItemId && !task.toCellId)
    return 'В задании не указана ячейка, куда переместить товар, поэтому завершить его нельзя. Отмените задание и переместите товар в разделе «Остатки».'
  return null
}

/** Finishing these takes more than a click: a scan, or a word about what will not happen. A move of a known stock row takes only a click. */
export const needsScan = (task: Task) =>
  !!cannotFinish(task) || !!postsNothing(task) || (task.type in TEXT && !(isMove(task) && task.metadata?.inventoryItemId))

/** Where the goods lie and which of them; without the stock, so that a count stays a count. */
const place = (item: InventoryItem, scan?: { name?: string; cellCode?: string }) =>
  [
    item.product?.name ?? scan?.name,
    item.cell?.code ?? scan?.cellCode ?? 'без ячейки',
    item.lotNumber && `партия ${item.lotNumber}`,
    item.serialNumber && `№ ${item.serialNumber}`,
    item.expiryDate && `до ${formatDate(item.expiryDate)}`,
  ].filter(Boolean).join(', ')

interface CompleteTaskFormProps {
  task: Task
  onClose: () => void
}

export function CompleteTaskForm({ task, onClose }: CompleteTaskFormProps) {
  const { complete } = useTaskTransition()
  const warning = postsNothing(task)
  const refusal = cannotFinish(task)
  if (refusal)
    return (
      <Modal open onClose={onClose} title={`Завершить: ${task.title}`}>
        <p className="p-6 text-sm text-[color:var(--ds-color-text-primary)]">{refusal}</p>
      </Modal>
    )
  if (!warning) return <ScanForm task={task} onClose={onClose} />
  return (
    <ConfirmDialog
      open
      title={`Завершить: ${task.title}`}
      confirmLabel="Завершить без проводки"
      onConfirm={() => complete.mutate({ id: task.id })}
      onClose={onClose}
    >
      {warning}
    </ConfirmDialog>
  )
}

/** Finishes a task like the terminal does: codes of the goods and the cell, then the same command with the same checks. */
function ScanForm({ task, onClose }: CompleteTaskFormProps) {
  const { complete } = useTaskTransition()
  const text = TEXT[task.type]!
  // The task names the goods and the destination; the scan is for goods that lie in several places.
  const moving = isMove(task)
  const counting = task.type === TaskType.COUNT
  const receiving = task.type === TaskType.RECEIVE
  const asksGoods = receiving ? !task.productId : counting || !task.metadata?.inventoryItemId

  const [product, setProduct] = useState<Product | null>(null)
  const [found, setFound] = useState<{ items: InventoryItem[]; name?: string; cellCode?: string } | null>(null)
  const [itemId, setItemId] = useState('')
  const [goodsError, setGoodsError] = useState('')
  const [cell, setCell] = useState<{ id: string; code: string } | null>(null)
  const [error, setError] = useState('')
  const [quantity, setQuantity] = useState(counting ? '' : String(task.quantity ?? ''))
  const [lot, setLot] = useState({ lotNumber: '', serialNumber: '', expiryDate: '' })

  const item = found?.items.find((i) => i.id === itemId)
  // A supply may bring more than was ordered.
  const limit = counting || (receiving && task.orderId) ? undefined : (task.quantity ?? item?.quantity)
  const amount = Number(quantity)
  const valid = quantity !== '' && Number.isInteger(amount) && amount >= (counting ? 0 : 1) && (limit === undefined || amount <= limit)
  const ready = valid && (counting || moving || !!cell) && (!asksGoods || moving || !!(receiving ? product : item))

  const onGoods = async (code: string) => {
    setProduct(null)
    setFound(null)
    setItemId('')
    setGoodsError('')
    try {
      const scan = await inventoryApi.scan(code, task.warehouseId)
      if (receiving) {
        if (scan.product) setProduct(scan.product)
        else setGoodsError(`Это не товар: ${code}`)
        return
      }
      const from = task.fromCellId ?? (counting ? task.toCellId : undefined)
      const items = (scan.inventoryItems ?? []).filter(
        (i) =>
          (!task.productId || i.productId === task.productId) &&
          (!from || i.cellId === from) &&
          !(moving && i.cellId === task.toCellId) &&
          (counting || i.quantity > 0),
      )
      if (!items.length) return setGoodsError(`Нет подходящего товара на складе: ${code}`)
      setFound({ items, name: scan.product?.name, cellCode: scan.cellCode })
      if (items.length === 1) setItemId(items[0].id)
    } catch (err) {
      setGoodsError(errorMessage(err))
    }
  }

  const onCell = async (code: string) => {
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

  const submit = () =>
    complete.mutate(
      {
        id: task.id,
        quantity: amount,
        ...(!counting && cell && { cellId: cell.id }),
        ...(item && { inventoryItemId: item.id }),
        // The stock at the moment of the scan: if it has changed since, the server refuses the count.
        ...(counting && item && { expectedQuantity: item.quantity }),
        ...(receiving && product && { productId: product.id }),
        ...(receiving && Object.fromEntries(Object.entries(lot).filter(([, value]) => value.trim()).map(([key, value]) => [key, value.trim()]))),
      },
      { onSuccess: onClose },
    )

  return (
    <Modal open onClose={onClose} title={text.title}>
      <div className="max-h-[75vh] space-y-4 overflow-y-auto p-6">
        <p className="text-sm text-[color:var(--ds-color-text-primary)]">{task.title}</p>
        {asksGoods && (
          <>
            <BarcodeScanner
              label={receiving ? 'Товар' : 'Товар или ячейка, где он лежит'}
              placeholder="Скан или код, затем Enter"
              autoFocus
              onScan={onGoods}
            />
            {found && found.items.length > 1 ? (
              <Select label="Что именно" required value={itemId} onChange={(e) => setItemId(e.target.value)}>
                <option value="">Выберите</option>
                {found.items.map((i) => <option key={i.id} value={i.id}>{place(i, found)}</option>)}
              </Select>
            ) : (
              <p role="status" className="flex items-center gap-1.5 text-sm text-[color:var(--ds-color-text-primary)]">
                {product || item ? (
                  <><Package aria-hidden className="h-4 w-4 shrink-0" /> Выбран товар: {product?.name ?? place(item!, found ?? undefined)}</>
                ) : (
                  !goodsError && (moving ? 'Скан нужен, только если товар лежит в нескольких местах или партиями' : 'Товар ещё не выбран')
                )}
              </p>
            )}
            {goodsError && <p role="alert" className="text-sm text-[color:var(--ds-color-status-danger-text)]">{goodsError}</p>}
          </>
        )}
        {!counting && !moving && (
          <>
            <BarcodeScanner
              label={asksGoods ? 'Ячейка, куда поставили' : 'Ячейка'}
              placeholder="Скан или код, затем Enter"
              autoFocus={!asksGoods}
              onScan={onCell}
            />
            <p role="status" className="flex items-center gap-1.5 text-sm text-[color:var(--ds-color-text-primary)]">
              {cell ? (
                <><MapPin aria-hidden className="h-4 w-4 shrink-0" /> Выбрана ячейка {cell.code}</>
              ) : (
                !error && 'Ячейка ещё не выбрана'
              )}
            </p>
            {error && <p role="alert" className="text-sm text-[color:var(--ds-color-status-danger-text)]">{error}</p>}
          </>
        )}
        <Input
          label={text.quantity}
          type="number"
          min={counting ? 0 : 1}
          max={limit}
          required
          helperText={
            task.type === TaskType.PUT_AWAY && task.quantity != null && !asksGoods
              ? `В задании: ${task.quantity}. Если разместить меньше, на остаток появится новое задание.`
              : moving
                ? `В задании: ${task.quantity}. Если переместить меньше, задание на остаток не появится.`
                : task.quantity != null ? `В задании: ${task.quantity}` : undefined
          }
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
        />
        {receiving && (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Input label="Партия" value={lot.lotNumber} onChange={(e) => setLot({ ...lot, lotNumber: e.target.value })} />
            <Input label="Серийный номер" value={lot.serialNumber} onChange={(e) => setLot({ ...lot, serialNumber: e.target.value })} />
            <Input label="Срок годности" type="date" value={lot.expiryDate} onChange={(e) => setLot({ ...lot, expiryDate: e.target.value })} />
          </div>
        )}
        <div className="flex justify-end gap-3">
          <Button variant="secondary" onClick={onClose}>Отмена</Button>
          <Button write disabled={!ready} loading={complete.isPending} onClick={submit}>{text.submit}</Button>
        </div>
      </div>
    </Modal>
  )
}
