'use client'

import { useState } from 'react'
import { useOrder, useOrderTransition } from '@/features/orders/api/use-orders'
import { FullPageSpinner } from '@/shared/ui/spinner'
import { EmptyState } from '@/shared/ui/empty-state'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card } from '@/shared/ui/card'
import { BarcodeScanner } from '@/widgets/inventory/barcode-scanner'
import Link from 'next/link'
import { ArrowLeft, Package, CheckCircle } from 'lucide-react'
import { OrderStatus, ORDER_STATUS_LABELS } from '@/entities/order/types'
import { ordersApi } from '@/features/orders/api/orders-api'
import { PickProgress } from './pick-progress'
import toast from 'react-hot-toast'
import { cn } from '@/shared/lib/cn'

export default function PickingPage({ params }: { params: { id: string } }) {
  const { id } = params
  const { data: order, isLoading, refetch } = useOrder(id)
  const transitions = useOrderTransition()
  const [scanError, setScanError] = useState<string | null>(null)

  if (isLoading) return <FullPageSpinner />
  if (!order) return <div className="p-6"><EmptyState title="Заказ не найден" /></div>

  const items = order.items ?? []
  const pickedCount = items.reduce((sum, item) => sum + (item.pickedQuantity ?? 0), 0)
  const totalCount = items.reduce((sum, item) => sum + item.requestedQuantity, 0)
  const allPicked = totalCount > 0 && pickedCount >= totalCount

  const onScan = async (barcode: string) => {
    const code = barcode.trim()
    const item = items.find((line) => line.product?.sku === code || line.product?.barcode === code)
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
    } catch {
      const message = `Ошибка сканирования: ${barcode}`
      setScanError(message)
      toast.error(message)
    }
  }

  const onMarkPicked = () => {
    transitions.markPicked.mutate(order.id)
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
        <span className="text-neutral-900 font-medium">Сборка</span>
      </div>

      <div className="flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900">Лист сборки</h1>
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
        <div className="h-2 bg-neutral-100 rounded-full overflow-hidden mt-2">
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
      <BarcodeScanner
        label="Сканировать товар"
        onScan={onScan}
      />

      {scanError && <p className="text-sm text-danger-700">{scanError}</p>}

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
                  isPicked ? 'border-success-500 bg-success-50' : 'border-neutral-200 bg-white'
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
                        isPicked ? 'text-success-800 line-through' : 'text-neutral-900'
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
                  <div className="text-lg font-bold text-neutral-900">
                    {pickedNow}/{item.requestedQuantity}
                  </div>
                  <div className="text-xs text-neutral-400">{item.product?.unit ?? 'шт'}</div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* Action */}
      {order.status === OrderStatus.IN_PICKING && (
        <div className="flex justify-end pt-2">
          <Button
            onClick={onMarkPicked}
            disabled={!allPicked}
            loading={transitions.markPicked.isPending}
          >
            <CheckCircle className="h-4 w-4 mr-1" />
            Завершить сборку ({pickedCount}/{totalCount})
          </Button>
        </div>
      )}
    </div>
  )
}
