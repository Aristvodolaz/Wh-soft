'use client'

import { useState } from 'react'
import { FileSpreadsheet } from 'lucide-react'
import { Button, Card, CardContent, CardHeader, EmptyState, ErrorState, Skeleton } from '@/shared/ui'
import { useAbcXyz } from '../api/use-micro'
import { errorMessage } from '../lib/format'
import { exportAnalysisXlsx } from '../lib/export-xlsx'
import { linkButtonSecondaryClass, PageHeader } from './page-header'

const percent = (share: number) => `${(share * 100).toFixed(1)} %`

export function AnalysisScreen() {
  const analysis = useAbcXyz()
  const [exportError, setExportError] = useState<string | null>(null)
  const items = analysis.data?.items ?? []

  const exportXlsx = () => {
    setExportError(null)
    try {
      exportAnalysisXlsx(items)
    } catch (err) {
      setExportError(errorMessage(err))
    }
  }

  return (
    <>
      <PageHeader
        title="Анализ ABC/XYZ"
        description={`Спрос по отгрузкам за ${analysis.data?.weeks ?? 12} недель. ABC — вклад товара в общий объём отгрузок, XYZ — стабильность спроса по неделям.`}
        actions={
          items.length > 0 ? (
            <button type="button" className={linkButtonSecondaryClass} onClick={exportXlsx}>
              <FileSpreadsheet aria-hidden="true" className="h-4 w-4" /> Выгрузить XLSX
            </button>
          ) : undefined
        }
      />
      {exportError && <p role="alert" className="mb-4 text-sm text-[color:var(--ds-color-status-danger-text)]">{exportError}</p>}

      {analysis.isLoading ? (
        <Skeleton className="h-60" />
      ) : analysis.isError ? (
        <ErrorState action={<Button variant="secondary" onClick={() => analysis.refetch()}>Повторить</Button>} />
      ) : items.length === 0 ? (
        <EmptyState title="Отгрузок за период нет" description="Анализ появится, когда будут выполнены расходы товара." />
      ) : (
        <div className="flex flex-col gap-6">
          <div className="grid gap-4 sm:grid-cols-2">
            <Card>
              <CardHeader><h2 className="text-base font-semibold">ABC: вклад в объём</h2></CardHeader>
              <CardContent className="text-sm">
                <p>A (80 % объёма): {analysis.data!.counts.A} товаров</p>
                <p>B (следующие 15 %): {analysis.data!.counts.B} товаров</p>
                <p>C (последние 5 %): {analysis.data!.counts.C} товаров</p>
              </CardContent>
            </Card>
            <Card>
              <CardHeader><h2 className="text-base font-semibold">XYZ: стабильность спроса</h2></CardHeader>
              <CardContent className="text-sm">
                <p>X (вариация до 10 %): {analysis.data!.stability.X} товаров</p>
                <p>Y (вариация до 25 %): {analysis.data!.stability.Y} товаров</p>
                <p>Z (вариация выше 25 %): {analysis.data!.stability.Z} товаров</p>
              </CardContent>
            </Card>
          </div>

          <div className="overflow-x-auto rounded-md border border-[color:var(--ds-color-border-default)]">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <caption className="sr-only">Классификация товаров по ABC и XYZ</caption>
              <thead className="bg-[color:var(--ds-color-surface-sunken)]">
                <tr>
                  <th scope="col" className="p-3 font-medium">Товар</th>
                  <th scope="col" className="p-3 font-medium">Отгружено</th>
                  <th scope="col" className="p-3 font-medium">В неделю</th>
                  <th scope="col" className="p-3 font-medium">Доля</th>
                  <th scope="col" className="p-3 font-medium">ABC</th>
                  <th scope="col" className="p-3 font-medium">Вариация</th>
                  <th scope="col" className="p-3 font-medium">XYZ</th>
                </tr>
              </thead>
              <tbody>
                {items.map((i) => (
                  <tr key={i.productId} className="border-t border-[color:var(--ds-color-border-default)]">
                    <td className="p-3">
                      <span className="font-medium">{i.name}</span>
                      <span className="block font-mono text-xs text-[color:var(--ds-color-text-secondary)]">{i.sku}</span>
                    </td>
                    <td className="p-3 tabular-nums">{i.total}</td>
                    <td className="p-3 tabular-nums">{i.weeklyAverage}</td>
                    <td className="p-3 tabular-nums">{percent(i.share)}</td>
                    <td className="p-3 font-semibold">{i.abc}</td>
                    <td className="p-3 tabular-nums">{percent(i.cv)}</td>
                    <td className="p-3 font-semibold">{i.xyz}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-[color:var(--ds-color-text-secondary)]">
            ABC считается по количеству отгруженных единиц, потому что цены товаров в микро-учёте не ведутся. Товары без отгрузок за период не попадают в таблицу.
          </p>
        </div>
      )}
    </>
  )
}
