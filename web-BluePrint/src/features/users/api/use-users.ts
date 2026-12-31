import { useQuery } from '@tanstack/react-query'
import { usersApi, type TenantUser } from './users-api'

export const userKeys = {
  all: ['users'] as const,
}

/** Everyone, the deactivated too: check `isActive` before offering a person for work. */
export function useUsers() {
  return useQuery({
    queryKey: userKeys.all,
    // The server returns at most 100 people at a time.
    queryFn: async () => {
      const items: TenantUser[] = []
      let cursor: string | undefined
      do {
        const page = await usersApi.list({ limit: 100, cursor, includeInactive: true })
        items.push(...page.items)
        cursor = page.nextCursor ?? undefined
      } while (cursor)
      return items
    },
  })
}
