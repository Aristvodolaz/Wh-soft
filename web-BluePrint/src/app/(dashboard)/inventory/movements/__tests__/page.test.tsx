import type { AxiosAdapter } from 'axios'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { apiClient } from '@/shared/api/client'
import MovementsPage from '../page'
import { nextDay } from '../next-day'

const original = apiClient.defaults.adapter
afterEach(() => {
  apiClient.defaults.adapter = original
})

it('the last day is included: the API gets the day after it', () => {
  expect(nextDay('2026-02-28')).toBe('2026-03-01')
  expect(nextDay('2026-12-31')).toBe('2027-01-01')
})

it('sends the chosen filters and shows names instead of ids', async () => {
  useAuthStore.setState({ selectedWarehouseId: 'wh-1' })
  const asked: Array<Record<string, string>> = []
  const answers: Record<string, unknown> = {
    '/users': { items: [{ id: 'u-1', firstName: 'Анна', lastName: 'К' }], nextCursor: null },
    '/warehouses/wh-1/zones': [{ id: 'z-1', name: 'Хранение' }],
    '/inventory/products': { items: [{ id: 'p-1', name: 'Молоко', sku: 'MILK' }], nextCursor: null },
    '/inventory/movements': {
      items: [{
        id: 'm-1', type: 'TRANSFER', quantity: 3, createdAt: '2026-03-02T10:00:00Z', productName: 'Молоко', sku: 'MILK',
        fromCellCode: 'DOCK', toCellCode: 'A-1', performerName: 'Анна К', lotNumber: 'L7',
      }],
      nextCursor: null,
    },
  }
  apiClient.defaults.adapter = (async (config) => {
    if (config.url === '/inventory/movements') asked.push(config.params)
    return { status: 200, statusText: '', headers: {}, config, data: answers[config.url ?? ''] ?? { items: [], total: 0 } }
  }) as AxiosAdapter

  render(<MovementsPage />)
  expect(await screen.findByText('DOCK → A-1')).toBeInTheDocument()
  expect(screen.getByText(/партия L7/)).toBeInTheDocument()

  await screen.findByRole('option', { name: 'Хранение' })
  await screen.findByRole('option', { name: 'Анна К' })
  fireEvent.change(screen.getByLabelText('С даты'), { target: { value: '2026-03-01' } })
  fireEvent.change(screen.getByLabelText('По дату'), { target: { value: '2026-03-02' } })
  fireEvent.change(screen.getByLabelText('Сотрудник'), { target: { value: 'u-1' } })
  fireEvent.change(screen.getByLabelText('Зона'), { target: { value: 'z-1' } })
  fireEvent.change(screen.getByLabelText('Товар'), { target: { value: 'p-1' } })
  await waitFor(() =>
    expect(asked.at(-1)).toMatchObject({
      warehouseId: 'wh-1', start: '2026-03-01', end_exclusive: '2026-03-03', performedBy: 'u-1', zoneId: 'z-1', productId: 'p-1',
    }),
  )
})
