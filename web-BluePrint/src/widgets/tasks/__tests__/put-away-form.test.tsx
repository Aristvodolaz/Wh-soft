import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import type { Task } from '@/entities/task/types'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { tasksApi } from '@/features/tasks/api/tasks-api'
import { PutAwayForm } from '../put-away-form'

afterEach(() => jest.restoreAllMocks())

it('takes the cell by its code and finishes the task with it; goods are not a cell', async () => {
  const scan = jest
    .spyOn(inventoryApi, 'scan')
    .mockResolvedValueOnce({ matchType: 'PRODUCT' })
    .mockResolvedValueOnce({ matchType: 'CELL', cellId: 'cell-1', cellCode: 'A-01' })
  const complete = jest.spyOn(tasksApi, 'complete').mockRejectedValueOnce(new Error('Товар не помещается')).mockResolvedValue({ id: 't1' } as Task)
  const onClose = jest.fn()
  render(<PutAwayForm task={{ id: 't1', warehouseId: 'w1', title: 'Размещение M-1', quantity: 4 } as Task} onClose={onClose} />)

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
