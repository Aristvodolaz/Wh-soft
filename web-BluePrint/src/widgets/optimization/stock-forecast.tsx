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

const CONFIDENCE = { HIGH: 'Высокая', MEDIUM: 'Средняя', LOW: 'Низкая' }

const COLUMNS = [
  { key: 'sku', header: 'Товар', render: (i: ForecastItem) => `${i.sku} · ${i.name}` },
  { key: 'pickQty', header: 'В ячейке отбора' },
  {
    key: 'avgDailyDemand',
    header: 'Прогноз расхода в день',
    render: (i: ForecastItem) => i.avgDailyDemand.toLocaleString('ru-RU', { maximumFractionDigits: 1 }),
  },
  { key: 'lasts', header: 'Хватит на', render: (i: ForecastItem) => lasts(i.hoursToZeroConservative) },
  {
    key: 'recommendedQty',
    header: 'Рекомендуем добавить',
    render: (i: ForecastItem) => (i.needsReplenishment ? i.recommendedQty : '—'),
  },
  {
    key: 'state',
    header: 'Пополнение',
    render: (i: ForecastItem) =>
      i.openReplenishTask ? (
        <Badge variant="in-progress">Задание создано</Badge>
      ) : i.needsReplenishment && i.reserveQty <= 0 ? (
        <Badge variant="failed">Нет запаса на складе</Badge>
      ) : i.needsReplenishment ? (
        <Badge variant="pending">Нужно пополнить</Badge>
      ) : (
        <Badge variant="active">Не нужно</Badge>
      ),
  },
  {
    key: 'source',
    header: 'Откуда',
    render: (i: ForecastItem) =>
      i.sourceCellCode ? `${i.sourceCellCode}, всего в запасе ${i.reserveQty}` : `В запасе ${i.reserveQty}`,
  },
  {
    key: 'reason',
    header: 'Почему',
    render: (i: ForecastItem) => <span className="block min-w-56">{i.reason ?? '—'}</span>,
  },
  {
    key: 'confidence',
    header: 'Достоверность',
    render: (i: ForecastItem) =>
      i.confidence ? `${CONFIDENCE[i.confidence.level]}, ±${i.confidence.weeklyErrorPct} % за неделю` : 'Мало данных',
  },
]

interface StockForecastProps {
  items: ForecastItem[]
  canCreate: boolean
  creating: boolean
  onCreate: () => void
  children?: React.ReactNode
}

/** The server sorts by time to zero, so the first rows are the most urgent. */
export function StockForecast({ items, canCreate, creating, onCreate, children }: StockForecastProps) {
  const known = items.filter((i) => i.avgDailyDemand > 0)
  const due = known.filter((i) => i.needsReplenishment && i.reserveQty > 0 && !i.openReplenishTask).length
  const silent = items.length - known.length
  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">Прогноз остатков</h2>
        {canCreate && due > 0 && (
          <Button write size="sm" loading={creating} onClick={onCreate}>{`Создать пополнения (${due})`}</Button>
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
          Срок посчитан для ячейки отбора, с запасом на случай повышенного спроса. Достоверность — обычное отклонение
          расхода за неделю от прогноза.
        </p>
        {children}
      </CardContent>
    </Card>
  )
}
