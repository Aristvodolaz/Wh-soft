import { act, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { render } from '@/__tests__/test-utils'
import type { Product } from '@/entities/inventory/types'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { ProductTable } from '@/widgets/inventory/product-table'
import { ProductPicker } from '@/widgets/orders/product-picker'

const pause = () => act(() => new Promise((resolve) => setTimeout(resolve, 400)))
const products = Array.from({ length: 30 }, (_, i) => ({ id: `p${i}`, sku: `S-${i}`, name: `Товар ${i}`, unit: 'PIECE' }) as Product)

afterEach(() => jest.restoreAllMocks())

it('leaves the table on the page the user opened', async () => {
  render(<ProductTable products={products} />)
  await pause()
  await userEvent.click(screen.getByRole('button', { name: /^2$|следующ/i }))
  expect(screen.getByText('S-29')).toBeInTheDocument()
  await pause()
  expect(screen.getByText('S-29')).toBeInTheDocument()
})

it('keeps the space typed before a pause', async () => {
  const list = jest.spyOn(inventoryApi, 'listProducts').mockResolvedValue({ items: [], nextCursor: null })
  render(<ProductPicker value="" onChange={() => {}} />)
  const input = screen.getByRole('textbox')
  await userEvent.type(input, 'молоко ')
  await pause()
  await userEvent.type(input, '3')
  await waitFor(() => expect(list).toHaveBeenLastCalledWith({ search: 'молоко 3', limit: 20 }))
})
