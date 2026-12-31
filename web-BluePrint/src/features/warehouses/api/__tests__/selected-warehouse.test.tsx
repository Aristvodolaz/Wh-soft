import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { Warehouse } from '@/entities/warehouse/types'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { useWarehouses } from '../use-warehouses'
import { warehouseApi } from '../warehouse-api'

afterEach(() => jest.restoreAllMocks())

it.each([
  ['a closed warehouse', 'gone', 'a'],
  ['nothing', null, 'a'],
  ['an open warehouse', 'b', 'b'],
])('with %s remembered the pages work with a warehouse of the list', async (_, remembered, expected) => {
  jest.spyOn(warehouseApi, 'list').mockResolvedValue({ items: [{ id: 'a' }, { id: 'b' }] as Warehouse[], nextCursor: null })
  useAuthStore.setState({ selectedWarehouseId: remembered })
  const client = new QueryClient()
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  const { result } = renderHook(() => useWarehouses(), { wrapper })
  await waitFor(() => expect(result.current.data).toHaveLength(2))
  expect(useAuthStore.getState().selectedWarehouseId).toBe(expected)
})
