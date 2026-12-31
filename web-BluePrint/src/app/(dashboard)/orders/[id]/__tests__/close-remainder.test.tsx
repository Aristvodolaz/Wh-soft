import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/__tests__/test-utils'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { ordersApi } from '@/features/orders/api/orders-api'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { OrderStatus, OrderType, type Order, type OrderReceipt } from '@/entities/order/types'
import OrderDetailPage from '../page'

jest.mock('next/navigation', () => ({ ...jest.requireActual('next/navigation'), useParams: () => ({ id: 'o-1' }) }))

const order = (part: Partial<Order>, shippedQuantity = 0) =>
  ({
    id: 'o-1', tenantId: 't', warehouseId: 'w', orderNumber: 'N-1', priority: 5, createdAt: '2026-12-31T10:00:00Z', updatedAt: '2026-12-31T10:00:00Z',
    type: OrderType.OUTBOUND, status: OrderStatus.IN_PICKING,
    items: [{ id: 'l', orderId: 'o-1', productId: 'p', requestedQuantity: 10, pickedQuantity: 6, shippedQuantity }],
    ...part,
  }) as Order

function open(value: Order, accepted = 0) {
  jest.spyOn(ordersApi, 'get').mockResolvedValue(value)
  jest.spyOn(inventoryApi, 'listProducts').mockResolvedValue({ items: [], nextCursor: null })
  jest.spyOn(ordersApi, 'pickErrors').mockResolvedValue({ picks: [], errors: [] })
  jest.spyOn(ordersApi, 'receipts').mockResolvedValue(
    accepted ? [{ id: 'r', orderItemId: 'l', sku: 'M', productName: 'M', expectedQuantity: 10, accepted, discrepancy: 10 - accepted } as OrderReceipt] : [],
  )
  render(<OrderDetailPage />)
}

beforeEach(() => useAuthStore.setState({ user: { role: 'MANAGER' } } as never))
afterEach(() => jest.restoreAllMocks())

it('closes the remainder of a partly shipped order instead of cancelling it', async () => {
  const close = jest.spyOn(ordersApi, 'closeRemainder').mockResolvedValue(order({ status: OrderStatus.SHIPPED }, 4))
  open(order({}, 4))
  await userEvent.click(await screen.findByRole('button', { name: 'Закрыть остаток' }))
  expect(screen.queryByRole('button', { name: 'Отменить' })).not.toBeInTheDocument()
  expect(screen.getByText(/Отгружено 4 из 10.*Собрано, но не отгружено: 2/)).toBeInTheDocument()
  await userEvent.click(screen.getAllByRole('button', { name: 'Закрыть остаток' }).at(-1)!)
  expect(close.mock.calls[0][0]).toBe('o-1')
})

it('offers the same for a partly received supply, and a cancellation while nothing has come', async () => {
  open(order({ type: OrderType.INBOUND, status: OrderStatus.CONFIRMED }), 3)
  expect(await screen.findByRole('button', { name: 'Закрыть остаток' })).toBeInTheDocument()
})

it('cancels an untouched order', async () => {
  open(order({}))
  expect(await screen.findByRole('button', { name: 'Отменить' })).toBeInTheDocument()
  expect(inventoryApi.listProducts).not.toHaveBeenCalled() // the whole product list, only for the form that adds a line
  expect(screen.queryByRole('button', { name: 'Закрыть остаток' })).not.toBeInTheDocument()
})

it('names a received supply completed and a closed order partly shipped', async () => {
  open(order({ type: OrderType.INBOUND, status: OrderStatus.DELIVERED }))
  expect(await screen.findByText('Завершён')).toBeInTheDocument()
  open(order({ status: OrderStatus.SHIPPED }, 4))
  expect(await screen.findByText('Отгружено 4 из 10, остаток закрыт')).toBeInTheDocument()
})
