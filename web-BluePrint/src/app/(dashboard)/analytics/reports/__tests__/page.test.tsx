import type { AxiosAdapter, AxiosResponse } from 'axios'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import toast from 'react-hot-toast'
import { render } from '@/__tests__/test-utils'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { saveFile, toXls } from '@/features/analytics/lib/export-report'
import { apiClient } from '@/shared/api/client'
import ReportsPage from '../page'

jest.mock('@/features/analytics/lib/export-report', () => {
  const real = jest.requireActual('@/features/analytics/lib/export-report')
  return { ...real, saveFile: jest.fn(), toXls: jest.fn(real.toXls) }
})
const save = jest.mocked(saveFile)
const original = apiClient.defaults.adapter
let rows: Array<Array<string | number | null>> = []

beforeEach(() => {
  save.mockClear()
  useAuthStore.setState({ selectedWarehouseId: 'w1' })
  apiClient.defaults.adapter = (async (config) => {
    const data = config.url?.includes('/analytics/reports')
      ? { title: 'Приёмка', header: ['Дата', 'Товар'], rows, dates: [0], timeZone: 'Asia/Omsk', generatedAt: '31.12.2026 12:00' }
      : [{ id: 'w1', name: 'Главный' }]
    return { status: 200, statusText: '', headers: {}, config, data } as AxiosResponse
  }) as AxiosAdapter
})
afterEach(() => {
  apiClient.defaults.adapter = original
})

const xls = async () => {
  const button = await screen.findByRole('button', { name: /XLS\)$/ })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
}

it('offers every required report and saves the filtered rows as .xls', async () => {
  rows = [['30.12.2026 10:00', 'Кофе'], ['30.12.2026 11:00', 'Чай']]
  render(<ReportsPage />)
  expect(screen.getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual(
    expect.arrayContaining(['stock', 'movements', 'orders', 'receipts', 'shipments', 'counts', 'pick-errors', 'employees', 'kpi', 'optimization']),
  )
  fireEvent.change(screen.getByLabelText('Содержит'), { target: { value: 'кофе' } })
  await xls()
  expect(jest.mocked(toXls).mock.calls[0][0].rows).toEqual([['30.12.2026 10:00', 'Кофе']])
  expect(save).toHaveBeenCalledWith(expect.any(Uint8Array), expect.stringMatching(/^Приёмка .*\(фильтр\)\.xls$/))
})

it('says why the report does not fit .xls and saves nothing', async () => {
  rows = [['30.12.2026 10:00', 'Ж'.repeat(32_768)]]
  const error = jest.spyOn(toast, 'error')
  render(<ReportsPage />)
  await xls()
  expect(error).toHaveBeenCalledWith(expect.stringMatching(/не поместится/))
  expect(save).not.toHaveBeenCalled()
})
