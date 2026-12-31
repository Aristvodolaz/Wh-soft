'use client'

import type { ReactNode } from 'react'
import Link from 'next/link'
import type { Performance } from '@/entities/analytics/types'
import type { ForecastItem } from '@/features/optimization/api/use-demand'
import type { SlottingPlan } from '@/features/optimization/api/use-slotting'
import { formatNumber, formatPercent } from '@/shared/lib/format'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { ErrorState } from '@/shared/ui/error-state'
import { KpiCard } from '@/shared/ui/kpi-card'

const NONE = 'Нет данных'
const percent = (value: number | null) => (value === null ? NONE : formatPercent(value))
const minutes = (value: number | null) => (value === null ? NONE : `${formatNumber(value)} мин`)
const metres = (value: number) => `${formatNumber(Math.round(value))} м`

function duration(hours: number | null): string {
  if (hours === null) return NONE
  if (hours < 1) return `${Math.round(hours * 60)} мин`
  return hours < 48 ? `${formatNumber(hours)} ч` : `${formatNumber(Math.round(hours / 2.4) / 10)} дн.`
}

function Panel({ title, href, link, rows }: { title: string; href: string; link: string; rows: Array<[string, ReactNode]> }) {
  return (
    <Card>
      <CardHeader>
        <h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">{title}</h2>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="space-y-2 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-4">
              <dt className="text-[color:var(--ds-color-text-secondary)]">{label}</dt>
              <dd className="text-right font-semibold text-[color:var(--ds-color-text-primary)]">{value}</dd>
            </div>
          ))}
        </dl>
        <Link href={href} className="text-sm font-medium text-[color:var(--ds-color-text-link)] underline">
          {link}
        </Link>
      </CardContent>
    </Card>
  )
}

interface PerformancePanelsProps {
  data?: Performance
  failed: boolean
  onRetry: () => void
  /** Both are slow on a large warehouse, so the panels do not wait: undefined = computing, null = failed. */
  forecast?: ForecastItem[] | null
  plan?: SlottingPlan | null
}

export function PerformancePanels({ data, failed, onRetry, forecast, plan }: PerformancePanelsProps) {
  if (!data && failed) {
    return (
      <ErrorState
        title="Не удалось загрузить показатели"
        action={<Button variant="secondary" onClick={onRetry}>Повторить</Button>}
      />
    )
  }
  const due = forecast?.filter((i) => i.needsReplenishment && !i.openReplenishTask).length
  return (
    <section aria-label="Показатели за 30 дней" className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard
          title="Точность комплектации"
          // Two digits: 99.99 % must not look like "no mistakes".
          value={data ? (data.pickAccuracyPct === null ? NONE : formatPercent(data.pickAccuracyPct, 2)) : ''}
          loading={!data}
        />
        <KpiCard title="Успешность заданий на сборку" value={data ? percent(data.pickTaskSuccessPct) : ''} loading={!data} />
        <KpiCard title="До отгрузки, медиана" value={data ? duration(data.medianOrderHours) : ''} loading={!data} />
        <KpiCard title="До отгрузки, среднее" value={data ? duration(data.avgOrderHours) : ''} loading={!data} />
        <KpiCard title="Отгружено за сутки" value={data?.shippedDay ?? 0} loading={!data} />
        <KpiCard title="Отгружено за 30 дней" value={data?.shippedMonth ?? 0} loading={!data} />
        <KpiCard
          title="Оборачиваемость за 30 дней"
          value={data ? (data.stockTurnover === null ? NONE : `${formatNumber(data.stockTurnover)} раза`) : ''}
          loading={!data}
        />
        <KpiCard title="Загрузка персонала в сменах" value={data ? percent(data.staffLoadPct) : ''} loading={!data} />
      </div>
      {data && (
        <>
          <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
            За 30 дней. Точность комплектации — доля отобранных строк заказов без зарегистрированных ошибок: строк{' '}
            {formatNumber(data.pickedLines)}, с ошибкой {formatNumber(data.wrongLines)}. Успешность — доля заданий на сборку без
            срыва: выполнено {data.picksCompleted}, сорвано {data.picksFailed}. Срок до отгрузки считается от подтверждения
            заказа. Оборачиваемость — отпущено единиц на единицу среднего остатка.
          </p>
          <div className="grid gap-4 lg:grid-cols-3">
            <Panel
              title="Пополнение"
              href="/analytics/recommendations"
              link="Открыть рекомендации"
              rows={[
                ['Товаров нужно пополнить', due ?? (forecast === null ? NONE : '…')],
                ['Заданий открыто', data.replenishment.open],
                ['Выполнено за 30 дней', data.replenishment.completed],
                ['Выполнено в срок', percent(data.replenishment.onTimePct)],
                ['Среднее время задания', minutes(data.replenishment.avgMinutes)],
                ['Медиана времени задания', minutes(data.replenishment.medianMinutes)],
              ]}
            />
            <Panel
              title="Размещение"
              href="/analytics/recommendations"
              link="Открыть план перемещений"
              rows={[
                ['Можно сократить пробег', plan === undefined ? '…' : !plan || plan.stopped ? NONE : metres(plan.savedTravelM)],
                ['Заданий открыто', data.slotting.open],
                ['Выполнено за 30 дней', data.slotting.completed],
                ['Расчётная экономия выполненных', metres(data.slotting.savedTravelM)],
              ]}
            />
            <Panel
              title="Погрузка"
              href="/orders/loading"
              link="Рассчитать погрузку"
              rows={[
                ['Средний занятый объём кузова', percent(data.loading.avgVolumePct)],
                ['Погрузок открыто', data.loading.open],
                ['Выполнено за 30 дней', data.loading.completed],
                ['Среднее время погрузки', minutes(data.loading.avgMinutes)],
                ['Медиана времени погрузки', minutes(data.loading.medianMinutes)],
              ]}
            />
          </div>
        </>
      )}
    </section>
  )
}

const CLASSES = [
  { abc: 'A', hint: 'Основной объём отборов' },
  { abc: 'B', hint: 'Средний спрос' },
  { abc: 'C', hint: 'Редкие отборы или без спроса' },
] as const

export function AbcClasses({ plan, failed }: { plan?: SlottingPlan; failed: boolean }) {
  const items = plan?.classified ?? []
  const known = items.some((i) => i.picks > 0)
  return (
    <Card>
      <CardHeader>
        <h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">ABC-анализ товаров в ячейках</h2>
      </CardHeader>
      <CardContent>
        {known ? (
          <dl className="grid gap-6 sm:grid-cols-3">
            {CLASSES.map(({ abc, hint }) => (
              <div key={abc}>
                <dt className="text-sm text-[color:var(--ds-color-text-secondary)]">{`Класс ${abc}. ${hint}`}</dt>
                <dd className="text-3xl font-bold text-[color:var(--ds-color-text-primary)]">
                  {items.filter((i) => i.abc === abc).length}
                </dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
            {plan ? 'Нет отборов за 12 недель, классы не посчитаны' : failed ? 'Не удалось посчитать классы' : 'Считаем классы…'}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
