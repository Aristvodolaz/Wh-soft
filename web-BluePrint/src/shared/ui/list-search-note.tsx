import type { UseQueryResult } from '@tanstack/react-query'
import { Button } from './button'

/** Says whether the rows found by `useListSearch` are all of them. */
export function ListSearchNote({ server }: { server: UseQueryResult<{ nextCursor: string | null }> }) {
  const text = server.isLoadingError
    ? 'Поиск неполный: сервер не ответил'
    : server.isLoading
      ? 'Ищем по всему списку…'
      : server.data?.nextCursor && 'Показаны не все совпадения. Уточните поиск, если нужной строки нет'
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 text-xs text-neutral-500 dark:text-neutral-400">
      {text && <span className="pt-2">{text}</span>}
      {server.isLoadingError && <Button size="sm" variant="secondary" onClick={() => server.refetch()}>Повторить</Button>}
    </div>
  )
}
