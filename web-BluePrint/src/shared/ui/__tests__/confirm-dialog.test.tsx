import { fireEvent, render, screen } from '@testing-library/react'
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
