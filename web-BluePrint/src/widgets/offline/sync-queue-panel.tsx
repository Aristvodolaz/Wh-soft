'use client'

import { useWriteBlock } from '@/shared/lib/write-block'
import type { OutboxEntry } from '@/shared/lib/offline/types'

function label(entry: OutboxEntry): string {
  if (entry.status === 'REJECTED' && entry.lastError?.code === 'CONFLICT') return 'Конфликт'
  if (entry.status === 'REJECTED') return 'Отклонено'
  return 'Ожидает'
}

/** Pending, rejected, and conflict rows. Retry is an operator action. */
export function SyncQueuePanel({
  entries,
  onRetry,
}: {
  entries: OutboxEntry[]
  onRetry: (opId: string) => void
}) {
  const blocked = useWriteBlock()
  if (!entries.length) return null
  return (
    <div className="rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 p-4 space-y-2">
      <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">Очередь синхронизации</h2>
      <ul className="space-y-2">
        {entries.map((entry) => (
          <li key={entry.opId} className="flex items-center justify-between gap-3 text-sm">
            <span>
              <span className="font-medium">{label(entry)}</span>
              <span className="text-neutral-500"> · {entry.type}</span>
              {entry.lastError ? <span className="text-neutral-500"> · {entry.lastError.message}</span> : null}
            </span>
            {entry.status === 'REJECTED' ? (
              <button type="button" disabled={!!blocked} title={blocked ?? undefined} className="text-primary-600 hover:underline disabled:cursor-not-allowed disabled:opacity-[var(--ds-opacity-disabled)]" onClick={() => onRetry(entry.opId)}>
                Повторить
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  )
}
