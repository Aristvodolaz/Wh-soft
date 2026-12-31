'use client'

import { useCallback, useSyncExternalStore } from 'react'
import { useQueryClient, type QueryFilters } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import { useOnline } from '@/shared/hooks/use-online'
import { Button } from './button'

const filter: QueryFilters = {
  type: 'active',
  predicate: ({ state }) => state.status === 'error' && state.data !== undefined,
}

/** Data on the screen that a later re-read failed to renew. A screen without any data shows its own error. */
export function StaleDataBanner() {
  const qc = useQueryClient()
  const online = useOnline()
  // The oldest time as the snapshot: a number compares by value.
  const since = useSyncExternalStore(
    useCallback((notify) => qc.getQueryCache().subscribe(notify), [qc]),
    () => Math.min(...qc.getQueryCache().findAll(filter).map((q) => q.state.dataUpdatedAt)),
    () => Infinity,
  )
  if (!online || since === Infinity) return null
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-2 border-b border-warning-500 bg-warning-50 px-6 py-2 text-sm text-warning-700 dark:bg-warning-950 dark:text-warning-400"
    >
      <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
      Данные не обновились. На экране состояние на {new Date(since).toLocaleTimeString('ru-RU')}.
      <Button variant="secondary" size="sm" type="button" onClick={() => void qc.refetchQueries(filter)}>
        Обновить
      </Button>
    </div>
  )
}
