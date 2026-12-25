import { cn } from '@/shared/lib/cn'
import { ChevronUp, ChevronDown } from 'lucide-react'
import { ErrorState } from './error-state'
import { TableSkeleton } from './skeleton'

interface Column<T> {
  key: keyof T | string
  header: string
  render?: (row: T) => React.ReactNode
  sortable?: boolean
  className?: string
  headerClassName?: string
}

interface TableProps<T> {
  columns: Column<T>[]
  data: T[]
  keyExtractor: (row: T) => string
  onRowClick?: (row: T) => void
  sortKey?: string
  sortDir?: 'asc' | 'desc'
  onSort?: (key: string) => void
  className?: string
  emptyMessage?: string
  /** Shows skeleton rows instead of data. */
  loading?: boolean
  /** Shows an error state with the message instead of data. */
  error?: string
  /** Rendered under the error message, usually a retry button. */
  errorAction?: React.ReactNode
  /** Accessible table name. */
  caption?: string
}

export function Table<T>({
  columns,
  data,
  keyExtractor,
  onRowClick,
  sortKey,
  sortDir,
  onSort,
  className,
  emptyMessage = 'Нет данных',
  loading,
  error,
  errorAction,
  caption,
}: TableProps<T>) {
  if (error) return <ErrorState className={className} description={error} action={errorAction} />
  if (loading) return <div className={className} role="status" aria-label="Загрузка"><TableSkeleton rows={5} cols={columns.length} /></div>
  return (
    // relative: the sr-only caption is absolute and would otherwise stretch the document.
    <div className={cn('relative overflow-x-auto', className)}>
      <table className="w-full text-sm">
        {caption && <caption className="sr-only">{caption}</caption>}
        <thead>
          <tr className="border-b border-neutral-200 dark:border-neutral-700">
            {columns.map((col) => (
              <th
                key={String(col.key)}
                scope="col"
                aria-sort={col.sortable && sortKey === String(col.key) ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
                className={cn(
                  'px-4 py-3 text-left text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-wide',
                  col.sortable && 'cursor-pointer select-none hover:text-neutral-700',
                  col.headerClassName
                )}
                onClick={() => col.sortable && onSort?.(String(col.key))}
              >
                <div className="flex items-center gap-1">
                  {col.header}
                  {col.sortable && sortKey === String(col.key) && (
                    <>
                      {sortDir === 'asc' ? (
                        <ChevronUp className="h-3.5 w-3.5" />
                      ) : (
                        <ChevronDown className="h-3.5 w-3.5" />
                      )}
                    </>
                  )}
                </div>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.length === 0 ? (
            <tr>
              <td
                colSpan={columns.length}
                className="px-4 py-12 text-center text-neutral-500 dark:text-neutral-400"
              >
                {emptyMessage}
              </td>
            </tr>
          ) : (
            data.map((row, idx) => (
              <tr
                key={keyExtractor(row)}
                className={cn(
                  'border-b border-neutral-100 dark:border-neutral-800 transition-colors',
                  idx % 2 === 0 ? 'bg-white dark:bg-neutral-900' : 'bg-neutral-50/50 dark:bg-neutral-800/50',
                  onRowClick && 'cursor-pointer hover:bg-primary-50 dark:hover:bg-neutral-800'
                )}
                onClick={() => onRowClick?.(row)}
              >
                {columns.map((col) => (
                  <td
                    key={String(col.key)}
                    className={cn('px-4 py-3 text-neutral-700 dark:text-neutral-200', col.className)}
                  >
                    {col.render
                      ? col.render(row)
                      : String((row as Record<string, unknown>)[String(col.key)] ?? '—')}
                  </td>
                ))}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}
