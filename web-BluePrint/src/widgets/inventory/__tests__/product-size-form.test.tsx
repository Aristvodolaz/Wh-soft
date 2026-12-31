import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Product } from '@/entities/inventory/types'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { ProductSizeForm } from '../product-size-form'

jest.mock('@/features/inventory/api/inventory-api', () => ({
  inventoryApi: { getProduct: jest.fn(), updateProduct: jest.fn() },
}))
const api = inventoryApi as jest.Mocked<typeof inventoryApi>

it('saves the size, weight and orientation and keeps the other attributes of the product', async () => {
  const product = { id: 'p', weight: 2, attributes: { dimensions: { length: 10, width: 20, height: 30 } } } as unknown as Product
  api.getProduct.mockResolvedValue({ ...product, attributes: { ...product.attributes, colour: 'red' } })
  api.updateProduct.mockResolvedValue(product)
  const onSaved = jest.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProductSizeForm product={product} onSaved={onSaved} />
    </QueryClientProvider>,
  )
  expect(screen.getByLabelText(/Высота/)).toHaveValue(30)
  fireEvent.change(screen.getByLabelText(/Длина/), { target: { value: '15.5' } })
  fireEvent.click(screen.getByLabelText('Нельзя класть на бок'))
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить размер' }))
  await waitFor(() => expect(onSaved).toHaveBeenCalled())
  expect(api.updateProduct).toHaveBeenCalledWith({
    id: 'p', weight: 2, attributes: { colour: 'red', thisSideUp: true, dimensions: { length: 15.5, width: 20, height: 30 } },
  })
})
