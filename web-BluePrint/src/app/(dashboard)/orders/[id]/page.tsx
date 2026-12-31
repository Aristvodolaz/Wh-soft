'use client'

import { useParams } from 'next/navigation'
import { useRef, useState } from 'react'
import { useOrder, useOrderReceipts, useOrderTransition, useAddOrderItem, useRemoveOrderItem } from '@/features/orders/api/use-orders'
import { useProducts } from '@/features/inventory/api/use-inventory'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card, CardHeader, CardContent } from '@/shared/ui/card'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Modal } from '@/shared/ui/modal'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { FullPageSpinner } from '@/shared/ui/spinner'
import { EmptyState } from '@/shared/ui/empty-state'
import { QueryError } from '@/shared/ui/query-error'
import { PickErrors } from '@/widgets/orders/pick-errors'
import { OrderStatus, orderStatusLabel } from '@/entities/order/types'
import { formatDateTime } from '@/shared/lib/format'
import Link from 'next/link'
import { ArrowLeft, Plus, Trash2 } from 'lucide-react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { addItemSchema } from './form-schema'
import { ReceiptHistory } from './receipt-history'
import { useHasRole } from '@/shared/hooks/use-permissions'
import { Role } from '@/entities/auth/types'

const STATUS_BADGE: Record<OrderStatus, 'active' | 'pending' | 'in-progress' | 'completed' | 'cancelled' | 'draft'> = {
  [OrderStatus.DRAFT]: 'draft',
  [OrderStatus.CONFIRMED]: 'pending',
  [OrderStatus.IN_PICKING]: 'in-progress',
  [OrderStatus.PICKED]: 'in-progress',
  [OrderStatus.IN_PACKING]: 'in-progress',
  [OrderStatus.PACKED]: 'pending',
  [OrderStatus.SHIPPED]: 'active',
  [OrderStatus.DELIVERED]: 'completed',
  [OrderStatus.CANCELLED]: 'cancelled',
  [OrderStatus.RETURNED]: 'cancelled',
}

type AddItemForm = z.infer<typeof addItemSchema>

export default function OrderDetailPage() {
  const { id } = useParams<{ id: string }>()
  const orderQuery = useOrder(id)
  const { data: order, isLoading } = orderQuery
  // The same role lists as on the server: a button that ends in «недостаточно прав» is not shown.
  const canManage = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  const isWorker = useHasRole(Role.WORKER)
  const canPick = canManage || isWorker
  const receiptsQuery = useOrderReceipts(id, canManage && order?.type === 'INBOUND' && order.status === OrderStatus.CONFIRMED)
  const transitions = useOrderTransition()
  const addItem = useAddOrderItem()
  const removeItem = useRemoveOrderItem()
  const [addItemOpen, setAddItemOpen] = useState(false)
  // Up to 20 requests: only for the form that needs the list, a few opened orders used to spend the request limit.
  const productsQuery = useProducts(addItemOpen)
  const [confirming, setConfirming] = useState<'ship' | 'shipPartial' | 'cancel' | 'close' | null>(null)
  // Kept until the shipment succeeds: a repeat after a lost answer must not ship the goods twice.
  const shipCommand = useRef<string | null>(null)

  const { register, handleSubmit, reset, formState: { errors } } = useForm<z.input<typeof addItemSchema>, unknown, AddItemForm>({
    resolver: zodResolver(addItemSchema),
    defaultValues: { requestedQuantity: 1 },
  })

  const onAddItem = (data: AddItemForm) => {
    addItem.mutate({ orderId: id, ...data }, {
      onSuccess: () => { setAddItemOpen(false); reset() },
    })
  }

  if (isLoading) return <FullPageSpinner />
  if (orderQuery.isLoadingError) return <QueryError query={orderQuery} title="Не удалось загрузить заказ" />
  if (!order) return <div className="p-6"><EmptyState title="Заказ не найден" /></div>

  const isPending = Object.values(transitions).some((m) => m.isPending)
  const canEditItems = canManage && order.status === OrderStatus.DRAFT
  const isInbound = order.type === 'INBOUND'
  const orderedUnits = order.items?.reduce((sum, item) => sum + item.requestedQuantity, 0) ?? 0
  const pickedUnits = order.items?.reduce((sum, item) => sum + (item.pickedQuantity ?? 0), 0) ?? 0
  const shippedUnits = order.items?.reduce((sum, item) => sum + (item.shippedQuantity ?? 0), 0) ?? 0
  const receivedUnits = receiptsQuery.data?.reduce((sum, receipt) => sum + receipt.accepted, 0) ?? 0
  // Goods already came in or left: the server refuses the cancellation, the remainder is closed instead.
  const isPartlyDone = isInbound ? receivedUnits > 0 : shippedUnits > 0
  const isOpen = ![OrderStatus.DELIVERED, OrderStatus.CANCELLED, OrderStatus.RETURNED, OrderStatus.SHIPPED].includes(order.status)

  const ship = (allowPartial: boolean) => {
    shipCommand.current ??= crypto.randomUUID()
    transitions.ship.mutate(
      { id: order.id, commandId: shipCommand.current, allowPartial },
      { onSuccess: () => { shipCommand.current = null } },
    )
  }

  return (
    <div className="p-6 space-y-6">
      <Link href={isWorker ? '/tasks/my' : '/orders'} className="flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-700 dark:text-neutral-400 dark:hover:text-neutral-200">
        <ArrowLeft className="h-4 w-4" />
        {isWorker ? 'Мои задачи' : 'Назад к заказам'}
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">
              {order.orderNumber || `Заказ #${order.id.slice(0, 8)}`}
            </h1>
            <Badge variant={STATUS_BADGE[order.status]}>
              {orderStatusLabel(order)}
            </Badge>
          </div>
          <p className="text-sm text-neutral-500 mt-1">Создан: {formatDateTime(order.createdAt)}</p>
          {!isInbound && !isOpen && shippedUnits > 0 && shippedUnits < orderedUnits && (
            <p className="text-sm text-neutral-700 dark:text-neutral-200 mt-1">
              Отгружено {shippedUnits} из {orderedUnits}, остаток закрыт
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {canManage && order.status === OrderStatus.DRAFT && (
            <Button size="sm" onClick={() => transitions.confirm.mutate(order.id)} loading={isPending}>
              Подтвердить
            </Button>
          )}
          {canPick && order.status === OrderStatus.CONFIRMED && !isInbound && (
            <Button size="sm" onClick={() => transitions.startPicking.mutate(order.id)} loading={isPending}>
              Начать сборку
            </Button>
          )}
          {canPick && order.status === OrderStatus.IN_PICKING && (
            <Link
              href={`/orders/${order.id}/picking`}
              className="inline-flex h-8 items-center rounded-md bg-primary-600 px-3 text-sm font-medium text-white hover:bg-primary-700"
            >
              Лист сборки
            </Link>
          )}
          {canManage && order.status === OrderStatus.IN_PICKING && pickedUnits > shippedUnits && (
            <Button size="sm" variant="secondary" onClick={() => setConfirming('shipPartial')} loading={isPending}>
              Отгрузить собранное
            </Button>
          )}
          {canPick && order.status === OrderStatus.PICKED && (
            <Button size="sm" onClick={() => transitions.startPacking.mutate(order.id)} loading={isPending}>
              Начать упаковку
            </Button>
          )}
          {canPick && order.status === OrderStatus.IN_PACKING && (
            <Button size="sm" variant="success" onClick={() => transitions.markPacked.mutate(order.id)} loading={isPending}>
              Упаковка завершена
            </Button>
          )}
          {canManage && (order.status === OrderStatus.PICKED || order.status === OrderStatus.PACKED) && (
            <Button size="sm" onClick={() => setConfirming('ship')} loading={isPending}>
              Отгрузить
            </Button>
          )}
          {canManage && order.status === OrderStatus.SHIPPED && (
            <Button size="sm" variant="success" onClick={() => transitions.deliver.mutate(order.id)} loading={isPending}>
              Доставлен
            </Button>
          )}
          {canManage && isOpen && (isPartlyDone ? (
            <Button size="sm" variant="secondary" onClick={() => setConfirming('close')} loading={isPending}>
              Закрыть остаток
            </Button>
          ) : (
            <Button size="sm" variant="danger" onClick={() => setConfirming('cancel')} loading={isPending}>
              Отменить
            </Button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card>
          <CardHeader><h3 className="font-semibold">Информация</h3></CardHeader>
          <CardContent className="space-y-3">
            <div>
              <p className="text-xs text-neutral-400">Тип</p>
              <p className="text-sm font-medium">{order.type === 'INBOUND' ? 'Входящий' : 'Исходящий'}</p>
            </div>
            <div>
              <p className="text-xs text-neutral-400">Приоритет</p>
              <p className="text-sm font-medium">{order.priority}</p>
            </div>
            {order.customerName && (
              <div>
                <p className="text-xs text-neutral-400">{isInbound ? 'Поставщик' : 'Клиент'}</p>
                <p className="text-sm font-medium">{order.customerName}</p>
              </div>
            )}
            {order.customerEmail && (
              <div>
                <p className="text-xs text-neutral-400">Email</p>
                <p className="text-sm">{order.customerEmail}</p>
              </div>
            )}
            {order.notes && (
              <div>
                <p className="text-xs text-neutral-400">Примечание</p>
                <p className="text-sm">{order.notes}</p>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader className="flex flex-row items-center justify-between">
            <h3 className="font-semibold">Позиции ({order.items?.length ?? 0})</h3>
            {canEditItems && (
              <Button size="sm" variant="secondary" onClick={() => setAddItemOpen(true)}>
                <Plus className="h-3.5 w-3.5" />
                Добавить
              </Button>
            )}
          </CardHeader>
          <CardContent className="p-0">
            {!order.items?.length ? (
              <EmptyState title="Нет позиций" className="py-8" />
            ) : (
              <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-neutral-100 dark:border-neutral-700">
                    <th className="px-4 py-2 text-left text-xs text-neutral-500 font-semibold">Товар</th>
                    <th className="px-4 py-2 text-right text-xs text-neutral-500 font-semibold">Кол-во</th>
                    {!isInbound && <th className="px-4 py-2 text-right text-xs text-neutral-500 font-semibold">Собрано</th>}
                    {!isInbound && <th className="px-4 py-2 text-right text-xs text-neutral-500 font-semibold">Отгружено</th>}
                    {canEditItems && <th className="w-10" />}
                  </tr>
                </thead>
                <tbody>
                  {order.items.map((item) => (
                    <tr key={item.id} className="border-b border-neutral-50 dark:border-neutral-700">
                      <td className="px-4 py-2">
                        <p className="font-medium">{item.product?.name ?? item.productId}</p>
                        {item.product?.sku && <p className="text-xs font-mono-sku text-neutral-400">{item.product.sku}</p>}
                      </td>
                      <td className="px-4 py-2 text-right font-medium">{item.requestedQuantity}</td>
                      {!isInbound && <td className="px-4 py-2 text-right text-neutral-500">{item.pickedQuantity ?? '—'}</td>}
                      {!isInbound && <td className="px-4 py-2 text-right text-neutral-500">{item.shippedQuantity ?? 0}</td>}
                      {canEditItems && (
                        <td className="px-2 py-2">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label={`Удалить позицию: ${item.product?.name ?? item.productId}`}
                            onClick={() => removeItem.mutate({ orderId: id, itemId: item.id })}
                            loading={removeItem.isPending}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-danger-500" />
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {!isInbound && order.status !== OrderStatus.DRAFT && <PickErrors orderId={order.id} />}
      <ReceiptHistory orderId={order.id} enabled={isInbound && !isWorker && order.status !== OrderStatus.DRAFT} />

      <ConfirmDialog
        open={confirming === 'cancel'}
        onClose={() => setConfirming(null)}
        onConfirm={() => transitions.cancel.mutate(order.id)}
        title={`Отменить ${order.orderNumber ?? 'заказ'}?`}
        confirmLabel={isInbound ? 'Отменить поставку' : 'Отменить заказ'}
        danger
      >
        Вернуть отменённый документ в работу нельзя.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirming === 'close'}
        onClose={() => setConfirming(null)}
        onConfirm={() => transitions.closeRemainder.mutate(order.id)}
        title={`Закрыть остаток: ${order.orderNumber ?? 'заказ'}?`}
        confirmLabel="Закрыть остаток"
      >
        {isInbound
          ? `Принято ${receivedUnits} из ${orderedUnits}. Непринятое запишется как недостача, поставка станет «Завершён».`
          : `Отгружено ${shippedUnits} из ${orderedUnits}. Резерв остатка снимется, заказ станет «Отгружен».`}
        {!isInbound && pickedUnits > shippedUnits && ` Собрано, но не отгружено: ${pickedUnits - shippedUnits}. Верните этот товар в ячейки.`}
        {' '}Вернуть остаток в работу нельзя.
      </ConfirmDialog>
      <ConfirmDialog
        open={confirming === 'ship' || confirming === 'shipPartial'}
        onClose={() => setConfirming(null)}
        onConfirm={() => ship(confirming === 'shipPartial')}
        title={`Отгрузить ${order.orderNumber ?? 'заказ'}?`}
        confirmLabel="Отгрузить"
      >
        {`Со склада спишется собранное: ${pickedUnits - shippedUnits} из ${orderedUnits}.`}
        {shippedUnits > 0 && ` Уже отгружено раньше: ${shippedUnits}.`}
      </ConfirmDialog>

      <Modal open={addItemOpen} onClose={() => setAddItemOpen(false)} title="Добавить позицию">
        <form onSubmit={handleSubmit(onAddItem)} className="p-6 space-y-4">
          {productsQuery.isLoadingError && <QueryError query={productsQuery} title="Не удалось загрузить товары" className="py-4" />}
          <Select label="Товар" required error={errors.productId?.message} {...register('productId')}>
            <option value="">{productsQuery.isLoading ? 'Загружаем товары…' : 'Выберите товар'}</option>
            {productsQuery.data?.map((p) => (
              <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>
            ))}
          </Select>
          <Input
            label="Количество"
            type="number"
            min="1"
            error={errors.requestedQuantity?.message}
            required
            {...register('requestedQuantity')}
          />
          <div className="flex justify-end gap-3 pt-2">
            <Button variant="secondary" type="button" onClick={() => setAddItemOpen(false)}>
              Отмена
            </Button>
            <Button type="submit" loading={addItem.isPending}>
              Добавить
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  )
}
