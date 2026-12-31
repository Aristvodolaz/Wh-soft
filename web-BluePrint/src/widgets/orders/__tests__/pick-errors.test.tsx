import type { AxiosAdapter, AxiosResponse } from 'axios'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { apiClient } from '@/shared/api/client'
import { PickErrors } from '../pick-errors'

const original = apiClient.defaults.adapter
const pick = {
  id: 'p1', orderItemId: 'l1', sku: 'S-1', productName: 'Кофе', quantity: 4, shippedQuantity: 0,
  cellCode: 'A-1', lotNumber: 'L-1', serialNumber: null, taskId: 't1', createdAt: '2026-12-30T10:00:00Z',
}
const calls: Array<{ method?: string; data: unknown }> = []

function open(role: string) {
  useAuthStore.setState({ user: { role } as never })
  const errors: object[] = []
  apiClient.defaults.adapter = (async (config) => {
    calls.push({ method: config.method, data: config.data && JSON.parse(config.data) })
    if (config.method === 'post') {
      errors.push({
        id: 'e1', orderItemId: 'l1', pickId: 'p1', sku: 'S-1', productName: 'Кофе', note: null,
        registeredByName: 'Анна', createdAt: '2026-12-31T10:00:00Z', ...JSON.parse(config.data),
      })
    }
    const data = config.method === 'post' ? {} : { picks: [pick], errors: [...errors] }
    return { status: 200, statusText: '', headers: {}, config, data } as AxiosResponse
  }) as AxiosAdapter
  render(<PickErrors orderId="o1" />)
}

beforeEach(() => { calls.length = 0 })
afterEach(() => {
  apiClient.defaults.adapter = original
  useAuthStore.setState({ user: null })
})

it('registers a mistake for a pick and shows it in the list', async () => {
  open('MANAGER')
  fireEvent.click(await screen.findByRole('button', { name: 'Зарегистрировать ошибку' }))
  expect(screen.getByText(/Остатки не изменятся/)).toBeInTheDocument()
  // Nothing has been shipped yet, so "after shipment" is not offered.
  expect(screen.queryByRole('option', { name: 'После отгрузки' })).toBeNull()
  expect(screen.getByLabelText(/Количество с ошибкой/)).toHaveAttribute('max', '4')
  fireEvent.change(screen.getByLabelText(/Что не так/), { target: { value: 'WRONG_LOT' } })
  fireEvent.change(screen.getByLabelText(/Когда выявлена/), { target: { value: 'CONTROL' } })
  fireEvent.change(screen.getByLabelText(/Количество с ошибкой/), { target: { value: '2' } })
  fireEvent.click(screen.getByRole('button', { name: 'Зарегистрировать' }))

  expect(await screen.findByText('Неверная партия')).toBeInTheDocument()
  expect(calls.filter((c) => c.method === 'post').map((c) => c.data)).toEqual([
    { pickId: 'p1', type: 'WRONG_LOT', stage: 'CONTROL', quantity: 2 },
  ])
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('lets an analyst read but not register', async () => {
  open('ANALYST')
  expect(await screen.findByText('Ошибок не зарегистрировано')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Зарегистрировать ошибку' })).toBeNull()
})

it('asks nothing of the server for a worker', () => {
  open('WORKER')
  expect(screen.queryByText('Ошибки комплектации')).toBeNull()
  expect(calls).toEqual([])
})
