import { render, screen } from '@testing-library/react'
import JsBarcode from 'jsbarcode'
import { BarcodeLabel } from '../barcode-label'

const draw = JsBarcode as unknown as jest.Mock
const drawn = () => draw.mock.calls.map(([, value, options]) => [value, options.format])
beforeEach(() => draw.mockReset())

// The server and the terminal find a cell by its barcode, else by its code; any other text on the label is not found.
it.each([
  ['a cell without a barcode: its code', null, 'CODE128', 'B-01-02-01'],
  ['a stored barcode', 'C-77', 'CODE128', 'C-77'],
  ['a stored EAN-13', '4600000000015', 'EAN13', '4600000000015'],
  ['twelve digits stay twelve', '200123456789', 'CODE128', '200123456789'],
])('%s', (_name, barcode, format, value) => {
  render(<BarcodeLabel code="B-01-02-01" barcode={barcode} />)
  expect(drawn()).toEqual([[value, format]])
})

it('thirteen digits that are not an EAN-13 go as Code 128', () => {
  draw.mockImplementationOnce(() => { throw new Error('invalid') })
  render(<BarcodeLabel code="A" barcode="4600000000010" />)
  expect(drawn()).toEqual([['4600000000010', 'EAN13'], ['4600000000010', 'CODE128']])
})

it('a Cyrillic code cannot be a barcode: says so instead of failing', () => {
  render(<BarcodeLabel code="Ряд-1" />)
  expect(draw).not.toHaveBeenCalled()
  expect(screen.getByText(/нужны латинские буквы/)).toBeInTheDocument()
})
