'use client'

import { useState } from 'react'
import { FileSpreadsheet } from 'lucide-react'
import { Button, EmptyState, ErrorState, Skeleton } from '@/shared/ui'
import { useHistory } from '../api/use-micro'
import { formatDateTime, operationLabel, signedQuantity } from '../lib/format'
import { exportOperationsXlsx } from '../lib/export-xlsx'
import { linkButtonSecondaryClass, PageHeader } from './page-header'

export function HistoryScreen() {
  const { data, isLoading, isError, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } = useHistory()
  const rows = data?.pages.flatMap((p) => p.items) ?? []
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)

  const exportAll = async () => {
    setExporting(true)
    setExportError(null)
    try {
      await exportOperationsXlsx()
    } catch {
      setExportError('Не удалось выгрузить файл. Попробуйте ещё раз.')
    } finally {
      setExporting(false)
    }
  }

  return (
    <>
      <PageHeader
        title="История"
        description="Все проведённые операции, новые сверху"
        actions={
          <button type="button" onClick={exportAll} disabled={exporting} className={linkButtonSecondaryClass}>
            <FileSpreadsheet aria-hidden="true" className="h-4 w-4" /> {exporting ? 'Выгрузка…' : 'Выгрузить XLSX'}
          </button>
        }
      />
      {exportError && <p role="alert" className="mb-3 text-sm">{exportError}</p>}
      {isLoading ? (
        <Skeleton className="h-40 w-full" />
      ) : isError ? (
        <ErrorState action={<Button variant="secondary" onClick={() => refetch()}>Повторить</Button>} />
      ) : rows.length === 0 ? (
        <EmptyState title="Операций пока нет" />
      ) : (
        <>
          <ul className="divide-y divide-[color:var(--ds-color-border-default)] rounded-lg border border-[color:var(--ds-color-border-default)] bg-[var(--ds-color-surface-default)] sm:hidden">
            {rows.map((m) => (
              <li key={m.id} className="space-y-1 px-3 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-sm">{operationLabel(m)}</span>
                  <span className="font-semibold tabular-nums">{signedQuantity(m)}</span>
                </div>
                <div className="text-sm">{m.productName} <span className="text-xs text-[color:var(--ds-color-text-secondary)]">{m.sku}</span></div>
                <div className="text-xs text-[color:var(--ds-color-text-secondary)]">{formatDateTime(m.createdAt)} · {m.performedByName ?? '—'}</div>
                {m.reason && <div className="text-xs">{m.reason}</div>}
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto rounded-lg border sm:block border-[color:var(--ds-color-border-default)] bg-[var(--ds-color-surface-default)]">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">История операций</caption>
              <thead className="text-[color:var(--ds-color-text-secondary)]">
                <tr>
                  {['Дата', 'Операция', 'Товар', 'Количество', 'Ответственный', 'Причина'].map((h) => (
                    <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[color:var(--ds-color-border-default)]">
                {rows.map((m) => (
                  <tr key={m.id}>
                    <td className="whitespace-nowrap px-3 py-2">{formatDateTime(m.createdAt)}</td>
                    <td className="px-3 py-2">{operationLabel(m)}</td>
                    <td className="px-3 py-2">{m.productName} <span className="text-xs text-[color:var(--ds-color-text-secondary)]">{m.sku}</span></td>
                    <td className="px-3 py-2 font-semibold tabular-nums">{signedQuantity(m)}</td>
                    <td className="px-3 py-2">{m.performedByName ?? '—'}</td>
                    <td className="px-3 py-2">{m.reason ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {hasNextPage && (
            <Button className="mt-4" variant="secondary" loading={isFetchingNextPage} onClick={() => fetchNextPage()}>Показать ещё</Button>
          )}
        </>
      )}
    </>
  )
}
