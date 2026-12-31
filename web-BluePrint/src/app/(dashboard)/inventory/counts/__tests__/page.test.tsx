import type { AxiosAdapter } from 'axios'
import { AxiosError, type AxiosResponse } from 'axios'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import { Role } from '@/entities/auth/types'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { apiClient } from '@/shared/api/client'
import StockCountsPage from '../page'

const original = apiClient.defaults.adapter
afterEach(() => {
  apiClient.defaults.adapter = original
})

it('records what was counted, keeps other lines after a refusal, and closes only a complete sheet', async () => {
  useAuthStore.setState({ selectedWarehouseId: 'wh-1', user: { id: 'u-1', role: Role.MANAGER } as never })
  const line = (id: string, sku: string) => ({
    id, inventoryItemId: `i-${id}`, sku, productName: sku, cellCode: 'A-1', lotNumber: null, serialNumber: null,
    expiryDate: null, expectedQuantity: 5, currentQuantity: 5, countedQuantity: null as number | null, countedAt: null,
  })
  const items = [line('l-1', 'MILK'), line('l-2', 'TEA')]
  const head = { id: 's-1', warehouseId: 'wh-1', zoneCode: null, status: 'OPEN', createdAt: '2026-03-02T10:00:00Z', createdBy: 'Анна', closedAt: null, closedBy: null }
  const sheet = () => ({
    ...head, items: items.map((l) => ({ ...l })), lines: 2,
    counted: items.filter((l) => l.countedQuantity !== null).length,
    discrepancies: items.filter((l) => l.countedQuantity !== null && l.countedQuantity !== l.expectedQuantity).length,
  })
  const posted: string[] = []
  let refuse = true
  apiClient.defaults.adapter = (async (config) => {
    const ok = (data: unknown) => ({ status: 200, statusText: '', headers: {}, config, data })
    if (config.method === 'post') {
      posted.push(config.url ?? '')
      if (config.url === '/inventory/counts/s-1/entries') {
        if (refuse) {
          refuse = false
          items[0].currentQuantity = 4 // the goods were moved meanwhile
          throw new AxiosError('conflict', undefined, config, null, {
            status: 409, statusText: '', headers: {}, config, data: { message: 'MILK: остаток изменился' },
          } as AxiosResponse)
        }
        for (const entry of JSON.parse(config.data).entries) {
          const target = items.find((l) => l.id === entry.lineId)!
          Object.assign(target, { countedQuantity: entry.countedQuantity, expectedQuantity: entry.expectedQuantity })
        }
      }
      if (config.url === '/inventory/counts/s-1/close') head.status = 'CLOSED'
      return ok(sheet())
    }
    if (config.url === '/inventory/counts') return ok([sheet()])
    if (config.url === '/inventory/counts/s-1') return ok(sheet())
    return ok(config.url?.endsWith('/zones') ? [] : { items: [], total: 0 })
  }) as AxiosAdapter

  render(<StockCountsPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Считать' }))
  const milk = await screen.findByLabelText(/Факт: MILK/)
  const tea = screen.getByLabelText(/Факт: TEA/)
  expect(screen.getByRole('button', { name: 'Закрыть ведомость' })).toBeDisabled()

  fireEvent.change(milk, { target: { value: '5' } })
  fireEvent.change(tea, { target: { value: '3' } })
  fireEvent.click(screen.getByRole('button', { name: 'Записать (2)' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('остаток изменился')
  // The moved line must be counted again; the other number is not lost.
  await waitFor(() => expect(screen.getByLabelText(/Факт: MILK/)).toHaveValue(null))
  expect(screen.getByLabelText(/Факт: TEA/)).toHaveValue(3)

  fireEvent.change(screen.getByLabelText(/Факт: MILK/), { target: { value: '4' } })
  fireEvent.click(screen.getByRole('button', { name: 'Записать (2)' }))
  expect(await screen.findByText('Недостача 2')).toBeInTheDocument()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Закрыть ведомость' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Закрыть ведомость' }))
  expect(screen.getByText(/Остатки изменятся по 1 поз/)).toBeInTheDocument()
  fireEvent.click(screen.getAllByRole('button', { name: 'Закрыть' }).at(-1)!)
  await waitFor(() => expect(posted).toContain('/inventory/counts/s-1/close'))
  expect((await screen.findAllByText('Закрыта')).length).toBeGreaterThan(0)
})
