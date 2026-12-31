import { AxiosError, type AxiosAdapter, type AxiosResponse } from 'axios'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import toast from 'react-hot-toast'
import { apiClient } from '@/shared/api/client'
import { useAddShift } from '../use-workload'

const original = apiClient.defaults.adapter
afterEach(() => {
  apiClient.defaults.adapter = original
  jest.restoreAllMocks()
})

it('says why the shift was refused when it overlaps another one', async () => {
  const message = 'У сотрудника уже есть смена в это время. Сначала снимите её'
  apiClient.defaults.adapter = (async (config) => {
    throw new AxiosError('refused', undefined, config, null, { status: 409, statusText: '', headers: {}, config, data: { message } } as AxiosResponse)
  }) as AxiosAdapter
  const shown = jest.spyOn(toast, 'error').mockReturnValue('')
  const client = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  const { result } = renderHook(() => useAddShift('w'), { wrapper })
  await act(() => result.current.mutateAsync({ userId: 'u', startsAt: '2027-01-01T08:00:00Z', endsAt: '2027-01-01T17:00:00Z' }).catch(() => undefined))
  expect(shown).toHaveBeenCalledWith(message)
})
