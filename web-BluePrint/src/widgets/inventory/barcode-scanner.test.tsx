import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BarcodeScanner } from './barcode-scanner'

it('takes a scanned, a slowly typed and a pasted code, and clears the field', async () => {
  const onScan = jest.fn()
  render(<BarcodeScanner label="Код" onScan={onScan} />)
  const field = screen.getByLabelText('Код')
  await userEvent.type(field, '4600000000015{Enter}')
  await userEvent.setup({ delay: 120 }).type(field, 'BOX-1{Enter}')
  await userEvent.click(field)
  await userEvent.paste(' MILK-1 ')
  await userEvent.keyboard('{Enter}{Enter}')
  expect(onScan.mock.calls).toEqual([['4600000000015'], ['BOX-1'], ['MILK-1']])
  expect(field).toHaveValue('')
})
