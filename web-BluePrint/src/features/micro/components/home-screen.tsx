'use client'

import Link from 'next/link'
import { ArrowDownToLine, ArrowUpFromLine, PackagePlus, AlertTriangle, Boxes, XCircle } from 'lucide-react'
import { Button, Card, CardContent, CardHeader, EmptyState, ErrorState, KpiCard, Skeleton } from '@/shared/ui'
import { useWriteBlock } from '@/shared/lib/write-block'
import { useSummary } from '../api/use-micro'
import { formatDateTime, operationLabel, signedQuantity } from '../lib/format'
import { linkButtonClass, linkButtonSecondaryClass, PageHeader } from './page-header'

export function HomeScreen() {
  const { data, isLoading, isError, refetch } = useSummary()
  const readOnly = !!useWriteBlock()

  return (
    <>
      <PageHeader
        title={data?.organizationName ?? 'Главная'}
        description="Сводка по товарам и последним операциям"
        actions={
          !readOnly && <>
            <Link href="/micro/inventory/new" className={linkButtonClass}>
              <PackagePlus aria-hidden="true" className="h-4 w-4" /> Новый товар
            </Link>
            <Link href="/micro/operations?type=receive" className={linkButtonSecondaryClass}>
              <ArrowDownToLine aria-hidden="true" className="h-4 w-4" /> Приход
            </Link>
            <Link href="/micro/operations?type=issue" className={linkButtonSecondaryClass}>
              <ArrowUpFromLine aria-hidden="true" className="h-4 w-4" /> Расход
            </Link>
          </>
        }
      />
      {isError ? (
        <ErrorState action={<Button variant="secondary" onClick={() => refetch()}>Повторить</Button>} />
      ) : (
        <>
          <div className="mb-6 grid gap-4 sm:grid-cols-3">
            <KpiCard title="Товаров" value={data?.productCount ?? 0} loading={isLoading} icon={<Boxes className="h-5 w-5" aria-hidden="true" />} />
            <KpiCard title="Мало на складе" value={data?.lowStockCount ?? 0} loading={isLoading} accent="warning" icon={<AlertTriangle className="h-5 w-5" aria-hidden="true" />} />
            <KpiCard title="Нет в наличии" value={data?.outOfStockCount ?? 0} loading={isLoading} accent="danger" icon={<XCircle className="h-5 w-5" aria-hidden="true" />} />
          </div>
          <Card>
            <CardHeader>
              <h2 className="text-base font-semibold">Последние операции</h2>
            </CardHeader>
            <CardContent>
              {isLoading ? (
                <Skeleton className="h-24 w-full" />
              ) : data && data.recent.length > 0 ? (
                <ul className="divide-y divide-[color:var(--ds-color-border-default)]">
                  {data.recent.map((m) => (
                    <li key={m.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                      <span className="min-w-0">
                        <span className="block truncate font-medium">{m.productName}</span>
                        <span className="text-xs text-[color:var(--ds-color-text-secondary)]">
                          {operationLabel(m)} · {formatDateTime(m.createdAt)}
                          {m.performedByName ? ` · ${m.performedByName}` : ''}
                        </span>
                      </span>
                      <span className="tabular-nums font-semibold">{signedQuantity(m)}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                <EmptyState title="Операций пока нет" description="Создайте первый товар или оформите приход." />
              )}
            </CardContent>
          </Card>
        </>
      )}
    </>
  )
}
