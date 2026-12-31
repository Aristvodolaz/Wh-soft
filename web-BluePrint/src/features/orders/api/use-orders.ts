import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { ordersApi } from './orders-api'
import type {
  UpdateOrderDto,
  AddOrderItemDto,
  OrderType,
  OrderStatus,
  RegisterPickErrorDto,
} from '@/entities/order/types'
import { errorMessage } from '@/features/micro/lib/format'
import { allPages } from '@/shared/lib/all-pages'
import toast from 'react-hot-toast'

export const orderKeys = {
  all: ['orders'] as const,
  list: (params?: object) => ['orders', 'list', params] as const,
  detail: (id: string) => ['orders', id] as const,
  pickErrors: (id: string) => ['orders', id, 'pick-errors'] as const,
  receipts: (id: string) => ['orders', id, 'receipts'] as const,
}

export function useOrders(params?: {
  warehouseId?: string
  type?: OrderType
  status?: OrderStatus
}, enabled = true) {
  return useQuery({
    enabled,
    queryKey: orderKeys.list(params),
    queryFn: () => allPages((page) => ordersApi.list({ ...params, ...page })),
    select: (page) => page.items,
  })
}

export function useOrderSearch(search: string, enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: [...orderKeys.all, 'search', search],
    queryFn: () => ordersApi.list({ search, limit: 20 }),
  })
}

export function useOrder(id: string) {
  return useQuery({
    queryKey: orderKeys.detail(id),
    queryFn: () => ordersApi.get(id),
    enabled: !!id,
  })
}

export function useOrderReceipts(id: string, enabled: boolean) {
  return useQuery({
    queryKey: orderKeys.receipts(id),
    queryFn: () => ordersApi.receipts(id),
    enabled,
  })
}

export function useCreateOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ordersApi.create,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: orderKeys.all })
      toast.success('Заказ создан')
    },
    onError: (error) => toast.error(errorMessage(error)),
  })
}

export function useUpdateOrder() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (dto: UpdateOrderDto & { id: string }) => ordersApi.update(dto),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: orderKeys.all })
      qc.invalidateQueries({ queryKey: orderKeys.detail(vars.id) })
    },
    onError: (error) => toast.error(errorMessage(error)),
  })
}

export function useOrderTransition() {
  const qc = useQueryClient()

  const invalidate = (id: string) => {
    qc.invalidateQueries({ queryKey: orderKeys.all })
    qc.invalidateQueries({ queryKey: orderKeys.detail(id) })
  }

  const confirm = useMutation({
    mutationFn: ordersApi.confirm,
    onSuccess: (_, id) => {
      invalidate(id)
      toast.success('Заказ подтверждён')
    },
    onError: (error) => toast.error(errorMessage(error)),
  })

  const startPicking = useMutation({
    mutationFn: ordersApi.startPicking,
    onSuccess: (_, id) => { invalidate(id); toast.success('Начата сборка') },
    onError: (error) => toast.error(errorMessage(error)),
  })

  const startPacking = useMutation({
    mutationFn: ordersApi.startPacking,
    onSuccess: (_, id) => { invalidate(id); toast.success('Начата упаковка') },
    onError: (error) => toast.error(errorMessage(error)),
  })

  const markPacked = useMutation({
    mutationFn: ordersApi.markPacked,
    onSuccess: (_, id) => { invalidate(id); toast.success('Упаковка завершена') },
    onError: (error) => toast.error(errorMessage(error)),
  })

  const ship = useMutation({
    mutationFn: ({ id, ...dto }: { id: string; commandId: string; allowPartial?: boolean }) =>
      ordersApi.shipPicked(id, dto),
    onSuccess: (result, { id }) => {
      invalidate(id)
      toast.success(result.status === 'SHIPPED' ? 'Заказ отгружен' : `Отгружено единиц: ${result.deducted}`)
    },
    onError: (error) => toast.error(errorMessage(error)),
  })

  const deliver = useMutation({
    mutationFn: ordersApi.deliver,
    onSuccess: (_, id) => { invalidate(id); toast.success('Заказ доставлен') },
    onError: (error) => toast.error(errorMessage(error)),
  })

  const cancel = useMutation({
    mutationFn: ordersApi.cancel,
    onSuccess: (_, id) => { invalidate(id); toast.success('Заказ отменён') },
    onError: (error) => toast.error(errorMessage(error)),
  })

  const closeRemainder = useMutation({
    mutationFn: ordersApi.closeRemainder,
    onSuccess: (_, id) => { invalidate(id); toast.success('Остаток закрыт') },
    onError: (error) => toast.error(errorMessage(error)),
  })

  return { confirm, startPicking, startPacking, markPacked, ship, deliver, cancel, closeRemainder }
}

export function usePickErrors(orderId: string) {
  return useQuery({
    queryKey: orderKeys.pickErrors(orderId),
    queryFn: () => ordersApi.pickErrors(orderId),
  })
}

export function useRegisterPickError(orderId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (dto: RegisterPickErrorDto) => ordersApi.registerPickError(orderId, dto),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: orderKeys.pickErrors(orderId) })
      qc.invalidateQueries({ queryKey: ['analytics'] })
      toast.success('Ошибка зарегистрирована')
    },
    onError: (error) => toast.error(errorMessage(error)),
  })
}

export function useAddOrderItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (dto: AddOrderItemDto & { orderId: string }) => ordersApi.addItem(dto),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: orderKeys.detail(vars.orderId) })
      toast.success('Позиция добавлена')
    },
    onError: (error) => toast.error(errorMessage(error)),
  })
}

export function useRemoveOrderItem() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ orderId, itemId }: { orderId: string; itemId: string }) =>
      ordersApi.removeItem({ orderId, itemId }),
    onSuccess: (_, vars) => {
      qc.invalidateQueries({ queryKey: orderKeys.detail(vars.orderId) })
      toast.success('Позиция удалена')
    },
    onError: (error) => toast.error(errorMessage(error)),
  })
}
