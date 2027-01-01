import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import { Role } from '@/entities/auth/types'
import { MovementType } from '@/entities/inventory/types'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { warehouseApi } from '@/features/warehouses/api/warehouse-api'
import InventoryPage from '../page'

const item = {
  id: 'i-1', productId: 'p-1', cellId: 'cell-a', cell: { id: 'cell-a', code: 'A-01' },
  product: { name: 'Молоко', sku: 'M-1' }, quantity: 5, reservedQuantity: 0, availableQuantity: 5,
}

beforeEach(() => {
  jest.spyOn(warehouseApi, 'list').mockResolvedValue({ items: [{ id: 'wh-1', name: 'Основной' }], nextCursor: null } as never)
  jest.spyOn(inventoryApi, 'listInventory').mockResolvedValue({ items: [item, { ...item, id: 'i-2', cellId: null, cell: null }], nextCursor: null } as never)
  jest.spyOn(inventoryApi, 'listMovements').mockResolvedValue({ items: [], nextCursor: null })
})
afterEach(() => jest.restoreAllMocks())

const signIn = (role: Role) => useAuthStore.setState({ selectedWarehouseId: 'wh-1', user: { id: 'u-1', role } as never })

it('moves goods of a row to a cell named by its code, and an unknown code moves nothing', async () => {
  signIn(Role.MANAGER)
  jest
    .spyOn(inventoryApi, 'scan')
    .mockResolvedValueOnce({ matchType: 'PRODUCT' })
    .mockResolvedValueOnce({ matchType: 'CELL', cellId: 'cell-b' })
  const move = jest.spyOn(inventoryApi, 'move').mockResolvedValue({} as never)
  render(<InventoryPage />)

  // Goods without a cell have no source to move from.
  const buttons = await screen.findAllByRole('button', { name: /Переместить: Молоко/ })
  expect(buttons).toHaveLength(1)
  fireEvent.click(buttons[0])
  fireEvent.change(screen.getByLabelText(/Ячейка-назначение/), { target: { value: '4600' } })
  fireEvent.click(screen.getByRole('button', { name: 'Переместить' }))
  expect(await screen.findByText('Это не ячейка: 4600')).toBeInTheDocument()
  expect(move).not.toHaveBeenCalled()

  fireEvent.change(screen.getByLabelText(/Ячейка-назначение/), { target: { value: 'B-02' } })
  fireEvent.click(screen.getByRole('button', { name: 'Переместить' }))
  await waitFor(() => expect(move).toHaveBeenCalledTimes(1))
  expect(move.mock.calls[0][0]).toMatchObject({
    inventoryItemId: 'i-1', fromCellId: 'cell-a', toCellId: 'cell-b', quantity: 1, type: MovementType.TRANSFER, warehouseId: 'wh-1',
  })
})

it('moves a part of a row, never more than is free, and shows the new free quantity after a refusal', async () => {
  signIn(Role.MANAGER)
  const row = (quantity: number) => ({ ...item, quantity, reservedQuantity: 2, availableQuantity: quantity - 2, lotNumber: 'L1' })
  const list = jest.mocked(inventoryApi.listInventory)
  list.mockResolvedValue({ items: [row(10)], nextCursor: null } as never)
  jest.spyOn(inventoryApi, 'scan').mockResolvedValue({ matchType: 'CELL', cellId: 'cell-b' })
  const move = jest
    .spyOn(inventoryApi, 'move')
    .mockRejectedValueOnce({ isAxiosError: true, response: { status: 422, data: { message: 'Не хватает свободного товара' } } })
    .mockResolvedValue({} as never)
  render(<InventoryPage />)

  fireEvent.click(await screen.findByRole('button', { name: /Переместить: Молоко/ }))
  expect(screen.getByText('Из ячейки A-01, доступно 8, в резерве 2, партия L1')).toBeInTheDocument()
  const quantity = screen.getByLabelText(/Количество/)
  const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Переместить' }))
  fireEvent.change(screen.getByLabelText(/Ячейка-назначение/), { target: { value: 'B-02' } })
  fireEvent.change(quantity, { target: { value: '9' } })
  submit()
  expect(await screen.findByText('Доступно только 8')).toBeInTheDocument()
  expect(move).not.toHaveBeenCalled()

  // Somebody took four units meanwhile: the server refuses and the form learns what is left.
  list.mockResolvedValue({ items: [row(6)], nextCursor: null } as never)
  fireEvent.change(quantity, { target: { value: '6' } })
  submit()
  expect(await screen.findByText(/доступно 4, в резерве 2/)).toBeInTheDocument()
  submit()
  expect(await screen.findByText('Доступно только 4')).toBeInTheDocument()
  expect(move).toHaveBeenCalledTimes(1)

  fireEvent.change(quantity, { target: { value: '3' } })
  submit()
  await waitFor(() => expect(move).toHaveBeenCalledTimes(2))
  expect(move.mock.calls[1][0]).toMatchObject({ inventoryItemId: 'i-1', fromCellId: 'cell-a', toCellId: 'cell-b', quantity: 3 })
})

it('hides a row without stock and reserve, keeps a fully reserved or an empty reserved one', async () => {
  signIn(Role.MANAGER)
  const row = (code: string, quantity: number, reservedQuantity: number) => ({
    ...item, id: code, cellId: code, cell: { id: code, code }, quantity, reservedQuantity, availableQuantity: quantity - reservedQuantity,
  })
  jest.mocked(inventoryApi.listInventory).mockResolvedValue({ items: [row('A-0', 0, 0), row('A-5', 5, 5), row('A-R', 0, 1)], nextCursor: null } as never)
  render(<InventoryPage />)
  expect(await screen.findByText('A-5')).toBeInTheDocument()
  expect(screen.getByText('A-R')).toBeInTheDocument()
  expect(screen.queryByText('A-0')).not.toBeInTheDocument()
  expect(screen.getByText('Позиций: 2')).toBeInTheDocument()
})

it('an analyst only looks', async () => {
  signIn(Role.ANALYST)
  render(<InventoryPage />)
  expect((await screen.findAllByText('Молоко')).length).toBe(2)
  expect(screen.queryByRole('button', { name: /Переместить/ })).not.toBeInTheDocument()
})
