'use client'

import { Card, CardHeader, CardContent } from '@/shared/ui/card'
import { EmptyState } from '@/shared/ui/empty-state'
import { Skeleton } from '@/shared/ui/skeleton'
import { Bar, BarChart, LabelList, ResponsiveContainer, XAxis, YAxis } from 'recharts'
import type { OrdersSummary } from '@/entities/analytics/types'

interface OrdersChartProps {
  data?: OrdersSummary
  loading?: boolean
}

const STATUSES: Array<[keyof OrdersSummary, string]> = [
  ['draft', 'Черновик'],
  ['confirmed', 'Подтверждён'],
  ['inPicking', 'В сборке'],
  ['picked', 'Собран'],
  ['inPacking', 'В упаковке'],
  ['packed', 'Упакован'],
  ['shipped', 'Отгружен'],
  ['delivered', 'Доставлен или завершён'],
  ['cancelled', 'Отменён'],
  ['returned', 'Возврат'],
]

/** Statuses that have orders, in the order an order goes through them. */
export function ordersByStatus(data?: OrdersSummary) {
  return STATUSES.map(([key, name]) => ({ name, count: data?.[key] ?? 0 })).filter((row) => row.count > 0)
}

export function OrdersChart({ data, loading }: OrdersChartProps) {
  const rows = ordersByStatus(data)

  return (
    <Card className="h-full">
      <CardHeader>
        <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">Заказы по статусам (30 дней)</h3>
      </CardHeader>
      <CardContent>
        {loading ? (
          <Skeleton className="h-56 w-full rounded" />
        ) : !rows.length ? (
          <EmptyState title="Заказов за 30 дней нет" className="py-10" />
        ) : (
          <div role="img" aria-label={rows.map((row) => `${row.name}: ${row.count}`).join(', ')}>
            <ResponsiveContainer width="100%" height={rows.length * 32 + 16}>
              <BarChart data={rows} layout="vertical" margin={{ right: 40 }}>
                <XAxis type="number" hide />
                <YAxis
                  type="category"
                  dataKey="name"
                  width={104}
                  tick={{ fontSize: 12, fill: 'var(--ds-color-text-secondary)' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Bar dataKey="count" fill="#3B82F6" barSize={16} radius={[0, 4, 4, 0]} isAnimationActive={false}>
                  <LabelList dataKey="count" position="right" fontSize={12} fill="var(--ds-color-text-primary)" />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
