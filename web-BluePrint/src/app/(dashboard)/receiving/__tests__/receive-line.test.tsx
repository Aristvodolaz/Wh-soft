import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { ordersApi } from '@/features/orders/api/orders-api'
import type { OrderItem } from '@/entities/order/types'
import { ReceiveLine } from '../receive-line'

afterEach(() => jest.restoreAllMocks())

it('sends lot, serial and expiry, repeats a lost receipt with the same command, and places by cell code', async () => {
  const receive = jest
    .spyOn(ordersApi, 'receive')
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce({ expected: 1, received: 1, accepted: 1, discrepancy: 0, inventoryItemId: 'i-1', placed: 0 })
  jest.spyOn(inventoryApi, 'scan').mockResolvedValue({ matchType: 'CELL', cellId: 'cell-uuid' })
  const place = jest.spyOn(ordersApi, 'place').mockResolvedValue({ quantity: 1, cellId: 'cell-uuid' })
  const onChange = jest.fn()
  const item = { id: 'line-1', productId: 'p-1', requestedQuantity: 1, product: { name: 'Сканер', sku: 'SC-1' } } as OrderItem
  render(<ReceiveLine orderId="o-1" warehouseId="wh-1" item={item} onChange={onChange} />)

  const accept = screen.getByRole('button', { name: 'Принять' })
  expect(accept).toBeDisabled() // nothing is counted for the user
  fireEvent.change(screen.getByLabelText(/Серийный номер/), { target: { value: 'SN-1' } })
  fireEvent.change(screen.getByLabelText(/Факт/), { target: { value: '2' } })
  expect(accept).toBeDisabled() // a serial is one unit
  fireEvent.change(screen.getByLabelText(/Факт/), { target: { value: '1' } })
  fireEvent.change(screen.getByLabelText('Партия'), { target: { value: 'L-1' } })
  fireEvent.change(screen.getByLabelText('Срок годности'), { target: { value: '2027-01-31' } })
  fireEvent.click(accept)
  await waitFor(() => expect(accept).toBeEnabled())
  fireEvent.click(accept)

  fireEvent.change(await screen.findByLabelText(/Ячейка/), { target: { value: 'A-1' } })
  expect(receive).toHaveBeenCalledTimes(2)
  expect(receive.mock.calls[0][2]).toMatchObject({ actualQuantity: 1, lotNumber: 'L-1', serialNumber: 'SN-1', expiryDate: '2027-01-31' })
  expect(receive.mock.calls[1][2].commandId).toBe(receive.mock.calls[0][2].commandId)

  fireEvent.click(screen.getByRole('button', { name: 'Разместить' }))
  expect(await screen.findByText(/Размещено: A-1/)).toBeInTheDocument()
  expect(place.mock.calls[0][2]).toMatchObject({ inventoryItemId: 'i-1', cellId: 'cell-uuid' })
  expect(onChange).toHaveBeenLastCalledWith({ received: 1, placed: 1 })
})

it('receives one line in two lots, places each, and closes with a shortage', async () => {
  const answer = { expected: 10, accepted: 0, placed: 0 }
  const receive = jest
    .spyOn(ordersApi, 'receive')
    .mockResolvedValueOnce({ ...answer, received: 6, discrepancy: 4, inventoryItemId: 'i-1' })
    .mockResolvedValueOnce({ ...answer, received: 9, discrepancy: 1, inventoryItemId: 'i-2' })
  jest.spyOn(inventoryApi, 'scan').mockResolvedValue({ matchType: 'CELL', cellId: 'cell-uuid' })
  const place = jest.spyOn(ordersApi, 'place').mockResolvedValue({ quantity: 3, cellId: 'cell-uuid' })
  const onChange = jest.fn()
  const item = { id: 'line-1', productId: 'p-1', requestedQuantity: 10, product: { name: 'Молоко', sku: 'M-1' } } as OrderItem
  render(<ReceiveLine orderId="o-1" warehouseId="wh-1" item={item} onChange={onChange} />)
  const fill = (label: string | RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } })

  fill(/Факт/, '6')
  fill('Партия', 'A')
  fireEvent.click(screen.getByRole('button', { name: 'Принять' }))
  expect(await screen.findByText('Принято: 6, осталось: 4')).toBeInTheDocument()

  fill(/Факт/, '3')
  fill('Партия', 'B')
  fireEvent.click(screen.getByLabelText(/закрыть строку с недостачей 1/))
  fireEvent.click(screen.getByRole('button', { name: 'Принять ещё партию' }))
  expect(await screen.findByText('Принято: 9')).toBeInTheDocument()
  expect(screen.queryByLabelText(/Факт/)).not.toBeInTheDocument()
  expect(receive.mock.calls[0][2].closeLine).toBeUndefined()
  expect(receive.mock.calls[1][2]).toMatchObject({ actualQuantity: 3, lotNumber: 'B', closeLine: true })
  expect(receive.mock.calls[1][2].commandId).not.toBe(receive.mock.calls[0][2].commandId)

  fireEvent.change(screen.getAllByLabelText(/Ячейка/)[1], { target: { value: 'A-2' } })
  fireEvent.click(screen.getAllByRole('button', { name: 'Разместить' })[1])
  expect(await screen.findByText('3 шт., партия B. Размещено: A-2')).toBeInTheDocument()
  expect(place.mock.calls[0][2]).toMatchObject({ inventoryItemId: 'i-2' })
  expect(onChange).toHaveBeenLastCalledWith({ received: 9, placed: 3 })
})
