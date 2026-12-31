import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { ordersApi } from '@/features/orders/api/orders-api'
import { warehouseApi } from '@/features/warehouses/api/warehouse-api'
import type { Order } from '@/entities/order/types'
import ReceivingPage from '../page'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }))

afterEach(() => jest.restoreAllMocks())

it('«Назад» from the goods changes the created supply and does not create a second one', async () => {
  jest.spyOn(warehouseApi, 'list').mockResolvedValue({ items: [{ id: 'wh-1', name: 'Основной' }], nextCursor: null } as never)
  jest.spyOn(inventoryApi, 'listProducts').mockResolvedValue({ items: [], nextCursor: null })
  const order = { id: 'o-1', orderNumber: 'PN-1', items: [] } as unknown as Order
  const create = jest.spyOn(ordersApi, 'create').mockResolvedValue(order)
  const update = jest.spyOn(ordersApi, 'update').mockResolvedValue({ ...order, orderNumber: 'PN-2' })
  render(<ReceivingPage />)

  await screen.findByRole('option', { name: 'Основной' })
  fireEvent.change(screen.getByLabelText(/Склад/), { target: { value: 'wh-1' } })
  fireEvent.click(screen.getByRole('button', { name: /Далее/ }))
  fireEvent.change(await screen.findByLabelText(/Номер поставки/), { target: { value: 'PN-1' } })
  fireEvent.click(screen.getByRole('button', { name: /Создать поставку/ }))

  await screen.findByText('Добавление товаров')
  fireEvent.click(screen.getByRole('button', { name: /Назад/ }))
  expect(screen.queryByRole('button', { name: /Создать поставку/ })).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /Назад/ })).not.toBeInTheDocument() // the warehouse is fixed
  fireEvent.change(screen.getByLabelText(/Номер поставки/), { target: { value: 'PN-2' } })
  fireEvent.click(screen.getByRole('button', { name: /Сохранить и продолжить/ }))

  expect(await screen.findByText('PN-2')).toBeInTheDocument()
  await waitFor(() => expect(update.mock.calls[0][0]).toMatchObject({ id: 'o-1', orderNumber: 'PN-2' }))
  expect(create).toHaveBeenCalledTimes(1)
})
