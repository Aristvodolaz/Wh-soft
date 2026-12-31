'use client'

import { useOrderReceipts } from '@/features/orders/api/use-orders'
import type { OrderReceipt } from '@/entities/order/types'
import { Badge } from '@/shared/ui/badge'
import { Card, CardHeader } from '@/shared/ui/card'
import { QueryError } from '@/shared/ui/query-error'
import { Table } from '@/shared/ui/table'
import { formatDate, formatDateTime } from '@/shared/lib/format'

/** What one row of the history says about the line. */
export function receiptResult(r: OrderReceipt): { label: string; variant: 'active' | 'pending' | 'in-progress' | 'failed' } {
  if (r.accepted === 0 && r.note) return { label: `Отказ, не принято: ${r.discrepancy}`, variant: 'failed' }
  if (r.discrepancy < 0) return { label: `Излишек: ${-r.discrepancy}`, variant: 'pending' }
  if (r.discrepancy === 0) return { label: 'Принято полностью', variant: 'active' }
  if (r.closesLine) return { label: `Недостача: ${r.discrepancy}`, variant: 'failed' }
  return { label: `Принято частично, осталось: ${r.discrepancy}`, variant: 'in-progress' }
}

const lotText = (r: OrderReceipt) =>
  [r.lotNumber && `партия ${r.lotNumber}`, r.serialNumber && `серийный номер ${r.serialNumber}`, r.expiryDate && `годен до ${formatDate(r.expiryDate)}`]
    .filter(Boolean)
    .join(', ')

export function ReceiptHistory({ orderId, enabled }: { orderId: string; enabled: boolean }) {
  const query = useOrderReceipts(orderId, enabled)
  if (!enabled) return null

  const columns = [
    {
      key: 'createdAt',
      header: 'Когда и кто',
      render: (r: OrderReceipt) => (
        <div>
          <p>{r.createdAt ? formatDateTime(r.createdAt) : 'Время не записано'}</p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">{r.performedByName ?? 'Сотрудник не указан'}</p>
        </div>
      ),
    },
    {
      key: 'productName',
      header: 'Товар',
      render: (r: OrderReceipt) => (
        <div>
          <p className="font-medium">{r.productName}</p>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">{[r.sku, lotText(r)].filter(Boolean).join(' · ')}</p>
        </div>
      ),
    },
    { key: 'expectedQuantity', header: 'Ожидалось' },
    { key: 'accepted', header: 'Принято', render: (r: OrderReceipt) => <span className="font-semibold">{r.accepted}</span> },
    {
      key: 'discrepancy',
      header: 'Результат',
      render: (r: OrderReceipt) => {
        const { label, variant } = receiptResult(r)
        return (
          <div className="space-y-1">
            <Badge variant={variant}>{label}</Badge>
            {r.note && <p className="text-xs">Причина: {r.note}</p>}
          </div>
        )
      },
    },
  ]

  return (
    <Card>
      <CardHeader><h2 className="font-semibold">История приёмки</h2></CardHeader>
      {query.isLoadingError ? (
        <QueryError query={query} title="Не удалось загрузить историю приёмки" />
      ) : (
        <Table
          caption="История приёмки"
          columns={columns}
          data={query.data ?? []}
          loading={query.isLoading}
          keyExtractor={(r) => r.id}
          emptyMessage="По этой поставке ещё ничего не принимали"
        />
      )}
    </Card>
  )
}
