import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/__tests__/test-utils'
import type { Product } from '@/entities/inventory/types'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { ordersApi } from '@/features/orders/api/orders-api'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { OrderStatus, OrderType, type Order } from '@/entities/order/types'
import OrderDetailPage from '../page'

jest.mock('next/navigation', () => ({ ...jest.requireActual('next/navigation'), useParams: () => ({ id: 'o-1' }) }))

const product = (sku: string) => ({ id: sku, sku, name: `Товар ${sku}` }) as Product
const draft = {
  id: 'o-1', tenantId: 't', warehouseId: 'w', orderNumber: 'N-1', priority: 5, createdAt: '2026-12-31T10:00:00Z', updatedAt: '2026-12-31T10:00:00Z',
  type: OrderType.OUTBOUND, status: OrderStatus.DRAFT, items: [],
} as unknown as Order

beforeEach(() => {
  useAuthStore.setState({ user: { role: 'MANAGER' } } as never)
  jest.spyOn(ordersApi, 'get').mockResolvedValue(draft)
})
afterEach(() => jest.restoreAllMocks())

it('finds a product on the server and never adds one that left the list', async () => {
  const list = jest.spyOn(inventoryApi, 'listProducts').mockImplementation(async (params) =>
    params?.search ? { items: [product('B-2')], nextCursor: null } : { items: [product('A-1')], nextCursor: 'more' },
  )
  const add = jest.spyOn(ordersApi, 'addItem').mockResolvedValue(draft as never)
  render(<OrderDetailPage />)
  await userEvent.click(await screen.findByRole('button', { name: /Добавить/ }))
  await userEvent.click(await screen.findByRole('radio', { name: /A-1/ }))
  expect(screen.getByText(/Показаны первые 1/)).toBeInTheDocument()

  await userEvent.type(screen.getByRole('textbox', { name: 'Поиск товара' }), 'b-2')
  const found = await screen.findByRole('radio', { name: /B-2/ })
  expect(list).toHaveBeenLastCalledWith({ search: 'b-2', limit: 20 })
  const submit = screen.getAllByRole('button', { name: 'Добавить' }).at(-1)!
  await userEvent.click(submit)
  expect(await screen.findByRole('alert')).toHaveTextContent('Выберите товар')
  expect(add).not.toHaveBeenCalled()

  await userEvent.click(found)
  await userEvent.click(submit)
  await waitFor(() => expect(add).toHaveBeenCalled())
  expect(JSON.stringify(add.mock.calls[0])).toContain('"productId":"B-2"')
})
