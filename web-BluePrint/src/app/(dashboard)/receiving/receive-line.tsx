'use client'

import { useRef, useState } from 'react'
import { ordersApi } from '@/features/orders/api/orders-api'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { errorMessage } from '@/features/micro/lib/format'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import type { OrderItem } from '@/entities/order/types'
import toast from 'react-hot-toast'

export interface LineResult {
  received: number
  placed: number
}

/** One supply line: the counted quantity with what is written on the goods, then the storage cell. */
export function ReceiveLine({
  orderId,
  warehouseId,
  item,
  onChange,
}: {
  orderId: string
  warehouseId: string
  item: OrderItem
  onChange: (result: LineResult) => void
}) {
  // One command per line: a line is received once, so a repeat after a lost answer is the same receipt.
  const commandId = useRef(crypto.randomUUID())
  const [quantity, setQuantity] = useState('')
  const [lotNumber, setLotNumber] = useState('')
  const [serialNumber, setSerialNumber] = useState('')
  const [expiryDate, setExpiryDate] = useState('')
  const [cellCode, setCellCode] = useState('')
  const [received, setReceived] = useState<{ quantity: number; inventoryItemId: string | null } | null>(null)
  const [placedIn, setPlacedIn] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const name = item.product?.name ?? item.productId
  const field = (part: string) => `${part}-${item.id}`

  const run = async (work: () => Promise<void>) => {
    setBusy(true)
    try {
      await work()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  const receive = () =>
    run(async () => {
      const result = await ordersApi.receive(orderId, item.id, {
        commandId: commandId.current,
        warehouseId,
        actualQuantity: Number(quantity),
        lotNumber: lotNumber.trim() || undefined,
        serialNumber: serialNumber.trim() || undefined,
        expiryDate: expiryDate || undefined,
      })
      setReceived({ quantity: result.received, inventoryItemId: result.inventoryItemId })
      onChange({ received: result.received, placed: result.placed })
    })

  const place = () =>
    run(async () => {
      if (!received?.inventoryItemId) return
      const { cellId } = await inventoryApi.scan(cellCode.trim(), warehouseId)
      if (!cellId) throw new Error(`Это не ячейка: ${cellCode}`)
      const placed = await ordersApi.place(orderId, item.id, {
        warehouseId,
        inventoryItemId: received.inventoryItemId,
        cellId,
      })
      setPlacedIn(cellCode.trim())
      onChange({ received: received.quantity, placed: placed.quantity })
    })

  const canReceive = /^\d+$/.test(quantity) && (!serialNumber.trim() || quantity === '1')

  return (
    <section aria-label={name} className="space-y-3 rounded-lg border border-neutral-200 p-4 dark:border-neutral-700">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">{name}</p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            {item.product?.sku} · ожидается {item.requestedQuantity}
          </p>
        </div>
        <Badge variant={placedIn ? 'active' : received ? 'in-progress' : 'pending'}>
          {placedIn ? `Размещено: ${placedIn}` : received ? `Принято: ${received.quantity}` : 'Ожидает приёмки'}
        </Badge>
      </div>

      {!received && (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input id={field('qty')} label="Факт" type="number" min="0" required value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            <Input id={field('lot')} label="Партия" maxLength={100} value={lotNumber} onChange={(e) => setLotNumber(e.target.value)} />
            <Input
              id={field('serial')}
              label="Серийный номер"
              maxLength={100}
              helperText="Серийный товар принимается по одной штуке"
              value={serialNumber}
              onChange={(e) => setSerialNumber(e.target.value)}
            />
            <Input id={field('expiry')} label="Срок годности" type="date" value={expiryDate} onChange={(e) => setExpiryDate(e.target.value)} />
          </div>
          <Button size="sm" loading={busy} disabled={!canReceive} onClick={receive}>
            Принять
          </Button>
        </>
      )}

      {received?.inventoryItemId && !placedIn && (
        <div className="flex items-end gap-3">
          <Input
            id={field('cell')}
            label="Ячейка (код или штрихкод)"
            value={cellCode}
            onChange={(e) => setCellCode(e.target.value)}
          />
          <Button size="sm" variant="secondary" loading={busy} disabled={!cellCode.trim()} onClick={place}>
            Разместить
          </Button>
        </div>
      )}
    </section>
  )
}
