'use client'

import type { ForecastItem } from '@/features/optimization/api/use-demand'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { Table } from '@/shared/ui/table'

const SHOWN = 20

function lasts(hours: number | null): string {
  if (hours === null) return 'Больше 60 дней'
  if (hours <= 0) return 'Закончился'
  return hours < 48 ? `${Math.floor(hours)} ч` : `${Math.floor(hours / 24)} дн.`
}

const COLUMNS = [
  { key: 'sku', header: 'Товар', render: (i: ForecastItem) => `${i.sku} · ${i.name}` },
  { key: 'pickQty', header: 'В ячейке отбора' },
  { key: 'reserveQty', header: 'В запасе' },
  { key: 'avgDailyDemand', header: 'Спрос в день' },
  { key: 'lasts', header: 'Хватит на', render: (i: ForecastItem) => lasts(i.hoursToZeroConservative) },
  {
    key: 'state',
    header: 'Пополнение',
    render: (i: ForecastItem) =>
      i.openReplenishTask ? (
        <Badge variant="in-progress">Задание создано</Badge>
      ) : i.needsReplenishment && i.reserveQty <= 0 ? (
        <Badge variant="failed">Нет запаса на складе</Badge>
      ) : i.needsReplenishment ? (
        <Badge variant="pending">{`Нужно ${i.recommendedQty}`}</Badge>
      ) : (
        <Badge variant="active">Не нужно</Badge>
      ),
  },
]

interface StockForecastProps {
  items: ForecastItem[]
  canCreate: boolean
  creating: boolean
  onCreate: () => void
}

/** The server sorts by time to zero, so the first rows are the most urgent. */
export function StockForecast({ items, canCreate, creating, onCreate }: StockForecastProps) {
  const known = items.filter((i) => i.avgDailyDemand > 0)
  const due = known.filter((i) => i.needsReplenishment && i.reserveQty > 0 && !i.openReplenishTask).length
  const silent = items.length - known.length
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">Прогноз остатков</h2>
        {canCreate && due > 0 && (
          <Button size="sm" loading={creating} onClick={onCreate}>{`Создать пополнения (${due})`}</Button>
        )}
      </CardHeader>
      <CardContent>
        <Table
          caption="Прогноз остатков"
          columns={COLUMNS}
          data={known.slice(0, SHOWN)}
          keyExtractor={(i) => i.productId}
          emptyMessage="Нет данных о спросе: загрузите историю или дождитесь первых отгрузок"
        />
        <p className="mt-3 text-sm text-[color:var(--ds-color-text-secondary)]">
          {known.length > SHOWN && `Показаны ${SHOWN} самых срочных из ${known.length}. `}
          {silent > 0 && `Без спроса за 90 дней: ${silent}. `}
          Срок посчитан для ячейки отбора, с запасом на случай повышенного спроса.
        </p>
      </CardContent>
    </Card>
  )
}
