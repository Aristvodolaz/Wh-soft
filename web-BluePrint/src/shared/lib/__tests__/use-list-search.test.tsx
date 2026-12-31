import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/__tests__/test-utils'
import type { Product } from '@/entities/inventory/types'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { ordersApi } from '@/features/orders/api/orders-api'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { OrderStatus, OrderType, type Order } from '@/entities/order/types'
import { ProductTable } from '@/widgets/inventory/product-table'
import { CommandPalette } from '@/shared/ui/command-palette'
import { LIST_CAP } from '../all-pages'

const product = (n: number) => ({ id: `p${n}`, sku: `S-${n}`, name: `Товар ${n}`, unit: 'PIECE' }) as Product
const list = (count: number) => Array.from({ length: count }, (_, i) => product(i))
const pause = () => act(() => new Promise((resolve) => setTimeout(resolve, 400)))

afterEach(() => jest.restoreAllMocks())

it('finds a row beyond the cut on the server and shows a known one once', async () => {
  const load = jest.spyOn(inventoryApi, 'listProducts').mockResolvedValue({ items: [product(7), product(77777)], nextCursor: 'more' })
  render(<ProductTable products={list(LIST_CAP)} initialSearch="s-7" />)
  expect(await screen.findByText(/Показаны не все/)).toBeInTheDocument()
  expect(load).toHaveBeenCalledWith({ search: 's-7', limit: 100 })
  expect(screen.getAllByText('S-7')).toHaveLength(1)
  await userEvent.click(screen.getByRole('button', { name: 'Следующая страница' }))
  // 111 of the loaded rows hold «S-7», the server adds one.
  expect(screen.getByText(/112/)).toBeInTheDocument()
})

it('says when the server part of the search failed', async () => {
  jest.spyOn(inventoryApi, 'listProducts').mockRejectedValue(new Error('offline'))
  render(<ProductTable products={list(LIST_CAP)} initialSearch="s-7" />)
  expect(await screen.findByText(/Поиск неполный/)).toBeInTheDocument()
  expect(screen.getByText('S-7')).toBeInTheDocument()
})

it('searches a whole list without the server', async () => {
  const load = jest.spyOn(inventoryApi, 'listProducts')
  render(<ProductTable products={list(30)} initialSearch="s-7" />)
  await pause()
  expect(screen.getByText('S-7')).toBeInTheDocument()
  expect(load).not.toHaveBeenCalled()
})

it('asks the server from the quick search, one request a list', async () => {
  useAuthStore.setState({ user: { role: 'MANAGER' } } as never)
  const products = jest.spyOn(inventoryApi, 'listProducts').mockResolvedValue({ items: [product(5)], nextCursor: null })
  const order = { id: 'o-1', orderNumber: 'N-900', type: OrderType.OUTBOUND, status: OrderStatus.DRAFT } as Order
  const orders = jest.spyOn(ordersApi, 'list').mockResolvedValue({ items: [order], nextCursor: null })
  render(<CommandPalette />)
  act(() => { window.dispatchEvent(new Event('open-command-palette')) })
  await userEvent.type(screen.getByPlaceholderText(/Поиск по складу/), 'n-900')
  expect(await screen.findByText('N-900')).toBeInTheDocument()
  expect(screen.getByText('S-5')).toBeInTheDocument()
  expect(orders).toHaveBeenCalledTimes(1)
  expect(products).toHaveBeenCalledTimes(1)
})
