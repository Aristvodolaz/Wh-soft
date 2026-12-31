import { useQuery } from '@tanstack/react-query'
import { LIST_CAP } from './all-pages'

/**
 * A whole list is searched in the browser. A cut one (LIST_CAP) is also searched on the server, otherwise a row beyond
 * the cut «does not exist».
 */
export function useListSearch<T extends { id: string }>(
  rows: T[],
  search: string,
  matches: (row: T, needle: string) => boolean,
  server: {
    key: readonly unknown[]
    load: (page: { search: string; limit: number }) => Promise<{ items: T[]; nextCursor: string | null }>
  },
) {
  const term = search.trim()
  const query = useQuery({
    queryKey: [...server.key, 'beyond', term],
    queryFn: () => server.load({ search: term, limit: 100 }),
    enabled: !!term && rows.length >= LIST_CAP,
  })
  const local = term ? rows.filter((row) => matches(row, term.toLowerCase())) : rows
  const known = new Set(local.map((row) => row.id))
  return {
    rows: [...local, ...(query.data?.items ?? []).filter((row) => !known.has(row.id))],
    server: query,
  }
}
