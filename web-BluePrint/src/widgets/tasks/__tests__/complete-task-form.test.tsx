import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import type { InventoryItem, Product } from '@/entities/inventory/types'
import { TaskType, type Task } from '@/entities/task/types'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { tasksApi } from '@/features/tasks/api/tasks-api'
import { CompleteTaskForm, needsScan } from '../complete-task-form'

afterEach(() => jest.restoreAllMocks())

it('takes the cell by its code and finishes the task with it; goods are not a cell', async () => {
  const scan = jest
    .spyOn(inventoryApi, 'scan')
    .mockResolvedValueOnce({ matchType: 'PRODUCT' })
    .mockResolvedValueOnce({ matchType: 'CELL', cellId: 'cell-1', cellCode: 'A-01' })
  const complete = jest.spyOn(tasksApi, 'complete').mockRejectedValueOnce(new Error('Товар не помещается')).mockResolvedValue({ id: 't1' } as Task)
  const onClose = jest.fn()
  render(<CompleteTaskForm task={{ id: 't1', warehouseId: 'w1', type: TaskType.PUT_AWAY, title: 'Размещение M-1', quantity: 4, metadata: { inventoryItemId: 'i1' } } as unknown as Task} onClose={onClose} />)

  const enter = (code: string) => {
    fireEvent.change(screen.getByLabelText('Ячейка'), { target: { value: code } })
    fireEvent.keyDown(screen.getByLabelText('Ячейка'), { key: 'Enter' })
  }
  const place = () => screen.getByRole('button', { name: 'Разместить' })
  // A scanner types into whatever has the focus.
  await waitFor(() => expect(screen.getByLabelText('Ячейка')).toHaveFocus())
  enter('4600')
  expect(await screen.findByRole('alert')).toHaveTextContent('Это не ячейка: 4600')
  expect(place()).toBeDisabled()

  enter('C-A-01')
  expect(await screen.findByText(/Выбрана ячейка A-01/)).toBeInTheDocument()
  expect(scan).toHaveBeenLastCalledWith('C-A-01', 'w1')
  fireEvent.change(screen.getByLabelText(/Количество/), { target: { value: '5' } })
  expect(place()).toBeDisabled()
  fireEvent.change(screen.getByLabelText(/Количество/), { target: { value: '3' } })

  // A refusal of the server keeps the form open.
  fireEvent.click(place())
  await waitFor(() => expect(complete).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(place()).toBeEnabled())
  expect(onClose).not.toHaveBeenCalled()
  fireEvent.click(place())
  await waitFor(() => expect(onClose).toHaveBeenCalled())
  expect(complete.mock.calls[1][0]).toEqual({ id: 't1', cellId: 'cell-1', quantity: 3 })
})

const enter = (label: string, code: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value: code } })
  fireEvent.keyDown(screen.getByLabelText(label), { key: 'Enter' })
}
const stock = (id: string, code: string, quantity: number) => ({ id, productId: 'p1', quantity, cellId: code, cell: { id: code, code } }) as InventoryItem
const manual = (type: TaskType) => ({ id: 't1', warehouseId: 'w1', title: 'Вручную', type }) as Task

it('a put-away created by hand asks for the goods first, and which of them', async () => {
  jest.spyOn(inventoryApi, 'scan')
    .mockResolvedValueOnce({ matchType: 'PRODUCT', inventoryItems: [stock('i1', 'A-01', 5), stock('i2', 'B-02', 3), stock('i3', 'C-03', 0)] })
    .mockResolvedValueOnce({ matchType: 'CELL', cellId: 'cell-9', cellCode: 'Z-09' })
  const complete = jest.spyOn(tasksApi, 'complete').mockResolvedValue({ id: 't1' } as Task)
  render(<CompleteTaskForm task={manual(TaskType.PUT_AWAY)} onClose={jest.fn()} />)
  enter('Товар или ячейка, где он лежит', '4600')
  const which = await screen.findByLabelText(/Что именно/)
  expect(screen.queryByRole('option', { name: 'C-03' })).toBeNull() // nothing there to move
  enter('Ячейка, куда поставили', 'Z-09')
  await screen.findByText(/Выбрана ячейка Z-09/)
  fireEvent.change(screen.getByLabelText(/Количество/), { target: { value: '4' } })
  const submit = screen.getByRole('button', { name: 'Разместить' })
  expect(submit).toBeDisabled()
  fireEvent.change(which, { target: { value: 'i2' } })
  expect(submit).toBeDisabled() // only 3 lie there
  fireEvent.change(which, { target: { value: 'i1' } })
  fireEvent.click(submit)
  await waitFor(() => expect(complete.mock.calls[0]?.[0]).toEqual({ id: 't1', quantity: 4, cellId: 'cell-9', inventoryItemId: 'i1' }))
})

it('a count sends the stock seen at the scan, accepts zero and does not show the stock', async () => {
  jest.spyOn(inventoryApi, 'scan').mockResolvedValue({ matchType: 'PRODUCT', product: { name: 'Молоко' } as Product, inventoryItems: [stock('i1', 'A-01', 517)] })
  const complete = jest.spyOn(tasksApi, 'complete').mockResolvedValue({ id: 't1' } as Task)
  render(<CompleteTaskForm task={manual(TaskType.COUNT)} onClose={jest.fn()} />)
  enter('Товар или ячейка, где он лежит', '4600')
  await screen.findByText(/Выбран товар: Молоко, A-01/)
  expect(document.body).not.toHaveTextContent('517')
  expect(screen.getByRole('button', { name: 'Записать' })).toBeDisabled() // an empty field is not zero
  fireEvent.change(screen.getByLabelText(/Пересчитано/), { target: { value: '0' } })
  fireEvent.click(screen.getByRole('button', { name: 'Записать' }))
  await waitFor(() => expect(complete.mock.calls[0]?.[0]).toEqual({ id: 't1', quantity: 0, inventoryItemId: 'i1', expectedQuantity: 517 }))
})

it('a receipt sends the product, the cell and what is written on the goods', async () => {
  jest.spyOn(inventoryApi, 'scan')
    .mockResolvedValueOnce({ matchType: 'PRODUCT', product: { id: 'p1', name: 'Молоко' } as Product })
    .mockResolvedValueOnce({ matchType: 'CELL', cellId: 'cell-9', cellCode: 'Z-09' })
  const complete = jest.spyOn(tasksApi, 'complete').mockResolvedValue({ id: 't1' } as Task)
  render(<CompleteTaskForm task={manual(TaskType.RECEIVE)} onClose={jest.fn()} />)
  enter('Товар', '4600')
  await screen.findByText(/Молоко/)
  enter('Ячейка, куда поставили', 'Z-09')
  await screen.findByText(/Выбрана ячейка Z-09/)
  fireEvent.change(screen.getByLabelText(/Принято/), { target: { value: '7' } })
  fireEvent.change(screen.getByLabelText('Партия'), { target: { value: ' L-1 ' } })
  fireEvent.click(screen.getByRole('button', { name: 'Принять' }))
  await waitFor(() => expect(complete.mock.calls[0]?.[0]).toEqual({ id: 't1', quantity: 7, cellId: 'cell-9', productId: 'p1', lotNumber: 'L-1' }))
})

const move = { id: 't1', warehouseId: 'w1', title: 'Пополнение', type: TaskType.REPLENISH, productId: 'p1', toCellId: 'Z-09', quantity: 4 } as Task

it('a move goes without a scan while the goods lie in one place, and names the lot when they do not', async () => {
  jest.spyOn(inventoryApi, 'scan').mockResolvedValue({ matchType: 'PRODUCT', inventoryItems: [stock('i1', 'A-01', 5), stock('i2', 'B-02', 6), stock('i3', 'Z-09', 2)] })
  const complete = jest.spyOn(tasksApi, 'complete').mockRejectedValueOnce(new Error('Товар лежит в нескольких местах')).mockResolvedValue({ id: 't1' } as Task)
  const onClose = jest.fn()
  render(<CompleteTaskForm task={move} onClose={onClose} />)
  fireEvent.click(screen.getByRole('button', { name: 'Переместить' }))
  await waitFor(() => expect(complete.mock.calls[0]?.[0]).toEqual({ id: 't1', quantity: 4 }))

  enter('Товар или ячейка, где он лежит', '4600')
  const which = await screen.findByLabelText(/Что именно/)
  expect(screen.queryByRole('option', { name: 'Z-09' })).toBeNull() // already there
  fireEvent.change(which, { target: { value: 'i2' } })
  await waitFor(() => expect(screen.getByRole('button', { name: 'Переместить' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Переместить' }))
  await waitFor(() => expect(complete.mock.calls[1]?.[0]).toEqual({ id: 't1', quantity: 4, inventoryItemId: 'i2' }))
  await waitFor(() => expect(onClose).toHaveBeenCalled())
})

it.each([
  [TaskType.TRANSFER, /Остатки не изменятся.*«Остатки»/],
  [TaskType.PICK, /Остатки и заказ не изменятся.*экране заказа/],
])('says that a %s made by hand changes nothing before closing it', async (type, text) => {
  const complete = jest.spyOn(tasksApi, 'complete').mockResolvedValue({ id: 't1' } as Task)
  render(<CompleteTaskForm task={manual(type)} onClose={jest.fn()} />)
  expect(screen.getByText(text)).toBeInTheDocument()
  expect(complete).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Завершить без проводки' }))
  await waitFor(() => expect(complete.mock.calls[0]?.[0]).toEqual({ id: 't1' }))
})

it('one click is enough when the task itself says everything', () => {
  const known = { quantity: 4, metadata: { inventoryItemId: 'i1' } }
  expect(needsScan({ ...move, ...known })).toBe(false)
  expect(needsScan({ ...manual(TaskType.PICK), ...known, orderId: 'o1' })).toBe(false)
  for (const type of [TaskType.PACK, TaskType.LOAD, TaskType.SHIP, TaskType.INSPECT]) expect(needsScan(manual(type))).toBe(false)
  for (const type of [TaskType.RECEIVE, TaskType.PUT_AWAY, TaskType.COUNT]) expect(needsScan(manual(type))).toBe(true)
})

it('a load with a scheme is finished on the terminal, not here', () => {
  const load = { ...manual(TaskType.LOAD), metadata: { loadingPlan: { steps: [] } } }
  expect(needsScan(load)).toBe(true)
  render(<CompleteTaskForm task={load} onClose={jest.fn()} />)
  expect(screen.getByText(/завершают на терминале.*рассчитайте погрузку заново/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^Завершить/ })).toBeNull()
})

it('a move of a known stock row without a destination says why it cannot be finished', () => {
  const task = { ...manual(TaskType.TRANSFER), quantity: 4, metadata: { inventoryItemId: 'i1' } } as Task
  expect(needsScan(task)).toBe(true)
  render(<CompleteTaskForm task={task} onClose={jest.fn()} />)
  expect(screen.getByText(/не указана ячейка, куда переместить/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: /^(Завершить|Переместить)/ })).toBeNull()
})
