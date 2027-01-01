'use client'

import { useParams } from 'next/navigation'
import { useState } from 'react'
import { useOrder } from '@/features/orders/api/use-orders'
import { FullPageSpinner } from '@/shared/ui/spinner'
import { EmptyState } from '@/shared/ui/empty-state'
import { QueryError } from '@/shared/ui/query-error'
import { Badge } from '@/shared/ui/badge'
import { Card } from '@/shared/ui/card'
import { BarcodeScanner } from '@/widgets/inventory/barcode-scanner'
import Link from 'next/link'
import { ArrowLeft, Package, CheckCircle } from 'lucide-react'
import { OrderStatus, ORDER_STATUS_LABELS } from '@/entities/order/types'
import { ordersApi } from '@/features/orders/api/orders-api'
import { PickProgress } from './pick-progress'
import { errorMessage, UNIT_LABEL } from '@/features/micro/lib/format'
import toast from 'react-hot-toast'
import { useWriteBlock } from '@/shared/lib/write-block'
import { cn } from '@/shared/lib/cn'

export default function PickingPage() {
  const { id } = useParams<{ id: string }>()
  const orderQuery = useOrder(id)
  const { data: order, isLoading, refetch } = orderQuery
  const blocked = useWriteBlock()
  const [scanError, setScanError] = useState<string | null>(null)

  if (isLoading) return <FullPageSpinner />
  if (orderQuery.isLoadingError) return <QueryError query={orderQuery} title="Не удалось загрузить заказ" />
  if (!order) return <div className="p-6"><EmptyState title="Заказ не найден" /></div>

  const items = order.items ?? []
  const pickedCount = items.reduce((sum, item) => sum + (item.pickedQuantity ?? 0), 0)
  const totalCount = items.reduce((sum, item) => sum + item.requestedQuantity, 0)
  const allPicked = totalCount > 0 && pickedCount >= totalCount

  const onScan = async (barcode: string) => {
    const code = barcode.trim()
    // A GS1 code carries an EAN-13 with a leading zero. A product on two lines goes to the one still open.
    const ean = /^0\d{13}$/.test(code) ? code.slice(1) : code
    const matching = items.filter((line) => line.product && [line.product.sku, line.product.barcode].some((v) => v === code || v === ean))
    const item = matching.find((line) => (line.pickedQuantity ?? 0) < line.requestedQuantity) ?? matching[0]
    if (!item) {
      const message = `Товар не найден в заказе: ${barcode}`
      setScanError(message)
      toast.error(message)
      return
    }
    try {
      await ordersApi.pick(order.id, {
        commandId: crypto.randomUUID(),
        barcode: code,
        quantity: 1,
        orderItemId: item.id,
      })
      setScanError(null)
      await refetch()
      toast.success(`Собрано: ${item.product?.name ?? code}`)
    } catch (error) {
      const message = errorMessage(error)
      setScanError(message)
      toast.error(message)
    }
  }

  const progress = totalCount > 0 ? Math.round((pickedCount / totalCount) * 100) : 0

  return (
    <div className="p-6 space-y-6 max-w-3xl mx-auto">
      {/* Header */}
      <div className="flex items-center gap-2 text-sm text-neutral-500">
        <Link href={`/orders/${id}`} className="hover:text-neutral-700 flex items-center gap-1">
          <ArrowLeft className="h-4 w-4" />
          Заказ {order.orderNumber ?? order.id.slice(0, 8)}
        </Link>
        <span>/</span>
        <span className="text-neutral-900 dark:text-neutral-100 font-medium">Сборка</span>
      </div>

      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">Лист сборки</h1>
          <p className="text-sm text-neutral-500 mt-0.5">
            {order.orderNumber} · {order.customerName ?? 'Нет получателя'}
          </p>
        </div>
        <Badge variant={order.status === OrderStatus.IN_PICKING ? 'in-progress' : 'pending'}>
          {ORDER_STATUS_LABELS[order.status]}
        </Badge>
      </div>

      {/* Progress */}
      <Card className="p-4">
        <PickProgress picked={pickedCount} total={totalCount} />
        <div className="h-2 bg-neutral-100 dark:bg-neutral-700 rounded-full overflow-hidden mt-2">
          <div
            className={cn(
              'h-full rounded-full transition-all duration-300',
              allPicked ? 'bg-success-500' : 'bg-primary-500'
            )}
            style={{ width: `${progress}%` }}
          />
        </div>
      </Card>

      {/* Scanner */}
      {blocked ? (
        <p className="text-sm text-[color:var(--ds-color-status-warning-text)]">{blocked}</p>
      ) : (
        <BarcodeScanner
          label="Сканировать товар"
          onScan={onScan}
        />
      )}

      {scanError && <p className="text-sm text-danger-700 dark:text-danger-400">{scanError}</p>}

      {/* Items checklist */}
      {items.length === 0 ? (
        <EmptyState title="Нет позиций" description="В заказе нет товаров для сборки" />
      ) : (
        <div className="space-y-2">
          {items.map((item) => {
            const pickedNow = item.pickedQuantity ?? 0
            const isPicked = pickedNow >= item.requestedQuantity
            return (
              <div
                key={item.id}
                className={cn(
                  'w-full flex items-center gap-4 p-4 rounded-lg border-2 text-left',
                  isPicked ? 'border-success-500 bg-success-50 dark:bg-success-950' : 'border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800'
                )}
              >
                <div
                  className={cn(
                    'shrink-0 w-8 h-8 rounded-full border-2 flex items-center justify-center',
                    isPicked
                      ? 'border-success-500 bg-success-500 text-white'
                      : 'border-neutral-300'
                  )}
                >
                  {isPicked && <CheckCircle className="h-5 w-5" />}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <Package className="h-4 w-4 text-neutral-400 shrink-0" />
                    <span
                      className={cn(
                        'font-medium text-sm',
                        isPicked ? 'text-success-800 dark:text-success-400 line-through' : 'text-neutral-900 dark:text-neutral-100'
                      )}
                    >
                      {item.product?.name ?? item.productId}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 mt-0.5">
                    <span className="font-mono-sku text-xs text-neutral-400">{item.product?.sku}</span>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <div className="text-lg font-bold text-neutral-900 dark:text-neutral-100">
                    {pickedNow}/{item.requestedQuantity}
                  </div>
                  <div className="text-xs text-neutral-400">{UNIT_LABEL[item.product?.unit ?? 'PIECE']}</div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {allPicked && (
        <p className="text-sm text-success-700 dark:text-success-400">
          Собрано полностью. Создано задание на отгрузку.
        </p>
      )}
    </div>
  )
}
