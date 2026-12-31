import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook, waitFor } from '@testing-library/react'
import { useUsers } from '../api/use-users'
import { usersApi } from '../api/users-api'

it('loads every page of users', async () => {
  const list = jest.spyOn(usersApi, 'list')
    .mockResolvedValueOnce({ items: [{ id: 'a' }], nextCursor: 'next' } as never)
    .mockResolvedValueOnce({ items: [{ id: 'b' }], nextCursor: null } as never)
  const client = new QueryClient()
  const { result } = renderHook(() => useUsers(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  })
  await waitFor(() => expect(result.current.data?.map((u) => u.id)).toEqual(['a', 'b']))
  expect(list.mock.calls).toEqual([[{ limit: 100, cursor: undefined, includeInactive: true }], [{ limit: 100, cursor: 'next', includeInactive: true }]])
})
