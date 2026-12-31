import type { QueryClient, QueryKey } from '@tanstack/react-query'

const PER_PAGE_MS = 2000

/** Requests one re-read of the open screens costs: long lists come in pages of 100 rows. */
function requests(qc: QueryClient, queryKey: QueryKey): number {
  return qc.getQueryCache().findAll({ queryKey, type: 'active' }).reduce((sum, { state }) => {
    const items = (state.data as { items?: unknown } | undefined)?.items
    return sum + (Array.isArray(items) ? Math.max(1, Math.ceil(items.length / 100)) : 1)
  }, 0)
}

/**
 * Re-reads data after server events. The first event acts at once; the next ones wait in proportion to the size of the
 * list, so a busy shift stays near 30 requests a minute against the server limit of 100. The last event is never lost.
 */
export function liveRefresh(qc: QueryClient) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const again = new Set<string>()

  const run = (key: string) => {
    void qc.invalidateQueries({ queryKey: [key] })
    timers.set(key, setTimeout(() => {
      timers.delete(key)
      if (again.delete(key)) run(key)
    }, Math.max(1, requests(qc, [key])) * PER_PAGE_MS))
  }

  return {
    refresh(key: string) {
      if (timers.has(key)) again.add(key)
      else run(key)
    },
    stop() {
      timers.forEach(clearTimeout)
      timers.clear()
      again.clear()
    },
  }
}
