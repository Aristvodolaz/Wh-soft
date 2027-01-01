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

/** Goods of one lot received and not placed yet, or already in a cell. */
interface Receipt {
  inventoryItemId: string
  label: string
  quantity: number
  placedIn: string | null
}

/** One supply line: received in parts, one per lot, each with what is written on the goods and its storage cell. */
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
  // One command per part: a repeat after a lost answer is the same receipt, the next lot is a new one.
  const commandId = useRef(crypto.randomUUID())
  const [quantity, setQuantity] = useState('')
  const [lotNumber, setLotNumber] = useState('')
  const [serialNumber, setSerialNumber] = useState('')
  const [expiryDate, setExpiryDate] = useState('')
  const [closeLine, setCloseLine] = useState(false)
  const [receipts, setReceipts] = useState<Receipt[]>([])
  const [received, setReceived] = useState(0)
  const [closed, setClosed] = useState(false)
  const [busy, setBusy] = useState(false)
  const name = item.product?.name ?? item.productId
  const field = (part: string) => `${part}-${item.id}`
  const left = item.requestedQuantity - received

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

  const report = (total: number, list: Receipt[]) => {
    setReceived(total)
    setReceipts(list)
    onChange({ received: total, placed: list.reduce((sum, r) => sum + (r.placedIn ? r.quantity : 0), 0) })
  }

  const receive = () =>
    run(async () => {
      const lot = lotNumber.trim()
      const serial = serialNumber.trim()
      const result = await ordersApi.receive(orderId, item.id, {
        commandId: commandId.current,
        warehouseId,
        actualQuantity: Number(quantity),
        lotNumber: lot || undefined,
        serialNumber: serial || undefined,
        expiryDate: expiryDate || undefined,
        closeLine: (closeLine && short) || undefined,
      })
      commandId.current = crypto.randomUUID()
      // A repeat after a lost answer says accepted 0; then the total tells what this part brought.
      const part = result.accepted || result.received - received
      const id = result.inventoryItemId
      const waiting = receipts.find((r) => r.inventoryItemId === id && !r.placedIn)
      const label = [lot && `партия ${lot}`, serial && `серийный номер ${serial}`].filter(Boolean).join(', ') || 'без партии'
      // The same lot again joins the goods that still wait for a cell: on the server it is one stock row.
      report(
        result.received,
        waiting
          ? receipts.map((r) => (r === waiting ? { ...r, quantity: r.quantity + part } : r))
          : id && part > 0
            ? [...receipts, { inventoryItemId: id, label, quantity: part, placedIn: null }]
            : receipts,
      )
      setClosed(result.discrepancy <= 0 || (closeLine && short))
      setQuantity('')
      setLotNumber('')
      setSerialNumber('')
      setExpiryDate('')
    })

  const place = (receipt: Receipt, code: string) =>
    run(async () => {
      const { cellId } = await inventoryApi.scan(code, warehouseId)
      if (!cellId) throw new Error(`Это не ячейка: ${code}`)
      await ordersApi.place(orderId, item.id, { warehouseId, inventoryItemId: receipt.inventoryItemId, cellId })
      report(received, receipts.map((r) => (r === receipt ? { ...r, placedIn: code } : r)))
    })

  const counted = /^\d+$/.test(quantity)
  const short = counted && Number(quantity) < left
  const canReceive = counted && (!serialNumber.trim() || quantity === '1') && (Number(quantity) > 0 || closeLine)
  const allPlaced = closed && receipts.every((r) => r.placedIn)
  const status = !received && !closed
    ? 'Ожидает приёмки'
    : !closed
      ? `Принято: ${received}, осталось: ${left}`
      : allPlaced && receipts.length > 0
        ? `Принято и размещено: ${received}`
        : `Принято: ${received}`

  return (
    <section aria-label={name} className="space-y-3 rounded-lg border border-neutral-200 p-4 dark:border-neutral-700">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-neutral-900 dark:text-neutral-100">{name}</p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            {item.product?.sku} · ожидается {item.requestedQuantity}
          </p>
        </div>
        <Badge variant={allPlaced ? 'active' : received || closed ? 'in-progress' : 'pending'}>{status}</Badge>
      </div>

      {receipts.map((receipt, i) => (
        <ReceivedLot key={i} id={field(`cell-${i}`)} receipt={receipt} busy={busy} onPlace={(code) => place(receipt, code)} />
      ))}

      {!closed && (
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
          {short && (
            <label className="flex items-center gap-2 text-sm text-neutral-700 dark:text-neutral-300">
              <input type="checkbox" checked={closeLine} onChange={(e) => setCloseLine(e.target.checked)} />
              Остальное не приехало, закрыть строку с недостачей {left - Number(quantity)}
            </label>
          )}
          <Button write size="sm" loading={busy} disabled={!canReceive} onClick={receive}>
            {received ? 'Принять ещё партию' : 'Принять'}
          </Button>
        </>
      )}
    </section>
  )
}

function ReceivedLot({
  id,
  receipt,
  busy,
  onPlace,
}: {
  id: string
  receipt: Receipt
  busy: boolean
  onPlace: (code: string) => void
}) {
  const [cellCode, setCellCode] = useState('')
  return (
    <div className="space-y-2 rounded-md border border-neutral-200 p-3 text-sm dark:border-neutral-700">
      <p className="text-neutral-800 dark:text-neutral-200">
        {receipt.quantity} шт., {receipt.label}
        {receipt.placedIn && `. Размещено: ${receipt.placedIn}`}
      </p>
      {!receipt.placedIn && (
        <div className="flex items-end gap-3">
          <Input id={id} label="Ячейка (код или штрихкод)" value={cellCode} onChange={(e) => setCellCode(e.target.value)} />
          <Button write size="sm" variant="secondary" loading={busy} disabled={!cellCode.trim()} onClick={() => onPlace(cellCode.trim())}>
            Разместить
          </Button>
        </div>
      )}
    </div>
  )
}
