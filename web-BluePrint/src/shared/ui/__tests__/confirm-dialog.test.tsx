import { fireEvent, render, screen } from '@testing-library/react'
import { WriteBlockContext } from '@/shared/lib/write-block'
import { ConfirmDialog } from '../confirm-dialog'

it('acts only on the named button and closes either way', () => {
  const onConfirm = jest.fn()
  const onClose = jest.fn()
  render(
    <ConfirmDialog open title="Отменить заказ" confirmLabel="Отменить заказ" danger onConfirm={onConfirm} onClose={onClose}>
      Резерв вернётся в остаток.
    </ConfirmDialog>,
  )
  expect(screen.getByRole('dialog', { name: 'Отменить заказ' })).toHaveTextContent('Резерв вернётся в остаток.')
  fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
  expect(onClose).toHaveBeenCalledTimes(1)
  expect(onConfirm).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Отменить заказ' }))
  expect(onClose).toHaveBeenCalledTimes(2)
  expect(onConfirm).toHaveBeenCalledTimes(1)
})

it('turns the action off when writing ends while the window is open', () => {
  const onConfirm = jest.fn()
  const dialog = (reason: string | null) => (
    <WriteBlockContext.Provider value={reason}>
      <ConfirmDialog open title="Отгрузить" confirmLabel="Отгрузить" onConfirm={onConfirm} onClose={jest.fn()}>
        Остаток спишется.
      </ConfirmDialog>
    </WriteBlockContext.Provider>
  )
  const { rerender } = render(dialog(null))
  expect(screen.getByRole('button', { name: 'Отгрузить' })).toBeEnabled()
  rerender(dialog('Срок истёк'))
  const action = screen.getByRole('button', { name: 'Отгрузить' })
  fireEvent.click(action)
  expect(action).toHaveAttribute('title', 'Срок истёк')
  expect(onConfirm).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Назад' })).toBeEnabled()
})
