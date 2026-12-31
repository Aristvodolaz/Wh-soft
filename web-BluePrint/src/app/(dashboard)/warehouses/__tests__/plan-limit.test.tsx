import type { ReactNode } from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { apiClient } from '@/shared/api/client'
import toast from 'react-hot-toast'
import WarehousesPage from '../page'

jest.mock('@/shared/hooks/use-permissions', () => ({ useHasRole: () => true }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }))

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{children}</QueryClientProvider>
)

it('a second warehouse outside the plan is refused with the reason, the form stays open', async () => {
  const refusal = 'Достигнут предел тарифа: активных складов — 1'
  jest.spyOn(apiClient, 'get').mockResolvedValue({ data: { data: [] } })
  jest.spyOn(apiClient, 'post').mockRejectedValue({ isAxiosError: true, response: { status: 409, data: { code: 'PLAN_WAREHOUSE_LIMIT', message: refusal } } })
  const error = jest.spyOn(toast, 'error').mockImplementation(() => undefined as never)
  render(<WarehousesPage />, { wrapper })
  fireEvent.click(screen.getByRole('button', { name: 'Добавить склад' }))
  fireEvent.change(screen.getByLabelText(/Название/), { target: { value: 'Второй' } })
  fireEvent.change(screen.getByLabelText(/Код/), { target: { value: 'TWO' } })
  fireEvent.click(screen.getByRole('button', { name: 'Создать' }))
  await waitFor(() => expect(error).toHaveBeenCalledWith(refusal))
  expect(screen.getByLabelText(/Название/)).toHaveValue('Второй')
})
