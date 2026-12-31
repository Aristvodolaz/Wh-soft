'use client'

import { useState } from 'react'
import { TASK_TYPE_LABELS, type TaskType } from '@/entities/task/types'
import type { DayForecast, TypeForecast, WorkloadForecast } from '@/features/employees/api/use-workload'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { Table } from '@/shared/ui/table'
import { dayLabel, duration } from './format'

const muted = 'text-sm text-[color:var(--ds-color-text-secondary)]'
const heading = 'text-lg font-semibold text-[color:var(--ds-color-text-primary)]'
/** Rounded up like the shortage: 1.02 shown as 1 would contradict "2 people are missing". `|| 0` drops "-0". */
const people = (value: number) => (Math.ceil(value * 10 - 1e-6) / 10 || 0).toLocaleString('ru-RU')

/** Tasks that exist and tasks that usually still arrive are different kinds of numbers, so both are named. */
const volume = (known: number, expected: number | null) =>
  expected ? `${known} + ещё около ${Math.round(expected)}` : String(known)

function Staffing({ day }: { day: DayForecast }) {
  if (day.fteShortage) return <Badge variant="failed">{`Не хватает: ${day.fteShortage}`}</Badge>
  if (day.fteSurplus) return <Badge variant="in-progress">{`Свободных: ${day.fteSurplus}`}</Badge>
  return <Badge variant="active">Хватает</Badge>
}

/** Difference between this team's time and the time at warehouse norms. */
function influence(day: DayForecast): string {
  const minutes = Math.round(day.projectedMinutes - day.normMinutes)
  if (!minutes) return 'Не меняет'
  return `${minutes > 0 ? '+' : '−'}${duration(Math.abs(minutes))}`
}

type TypeRow = TypeForecast & { type: TaskType }

export function ForecastPanel({ forecast }: { forecast: WorkloadForecast }) {
  const [chosen, setChosen] = useState<string | null>(null)
  const { days, historyWeeks } = forecast
  const day = days.find((d) => d.day === chosen) ?? days[0]
  if (!day) return null
  const types = Object.entries(day.byType)
    .map(([type, t]) => ({ type: type as TaskType, ...t }))
    .sort((a, b) => b.minutes - a.minutes)
  return (
    <>
      <Card>
        <CardHeader><h2 className={heading}>По дням</h2></CardHeader>
        <CardContent>
          <Table
            caption="Прогноз по дням"
            columns={[
              { key: 'day', header: 'День', render: (d: DayForecast) => dayLabel(d.day) },
              { key: 'tasks', header: 'Заданий', render: (d: DayForecast) => volume(d.tasks, d.expectedTasks) },
              { key: 'norm', header: 'По нормам', render: (d: DayForecast) => duration(d.normMinutes) },
              { key: 'influence', header: 'Влияние темпа', render: influence },
              { key: 'needed', header: 'Нужно людей', render: (d: DayForecast) => people(d.fteNeeded) },
              { key: 'planned', header: 'Запланировано', render: (d: DayForecast) => d.fteAvailable },
              { key: 'staffing', header: 'Итог', render: (d: DayForecast) => <Staffing day={d} /> },
              {
                key: 'open',
                header: 'Подробно',
                render: (d: DayForecast) => (
                  <Button size="sm" variant="secondary" aria-pressed={d.day === day.day} onClick={() => setChosen(d.day)}>
                    {d.day === day.day ? 'Показан' : 'Показать'}
                  </Button>
                ),
              },
            ]}
            data={days}
            keyExtractor={(d) => d.day}
          />
          <p className={`mt-3 ${muted}`}>
            {historyWeeks
              ? `Ожидаемые задания — среднее за тот же день недели, недель в расчёте: ${historyWeeks}. `
              : 'Истории меньше двух недель, поэтому учтены только уже созданные задания. '}
            Просроченные задания и задания без срока отнесены к сегодняшнему дню. «Нужно людей» — в полных сменах,
            итог учитывает настоящую длину смен.
          </p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader><h2 className={heading}>{`Операции, ${dayLabel(day.day)}`}</h2></CardHeader>
        <CardContent>
          <Table
            caption="Загрузка по типам операций"
            columns={[
              { key: 'type', header: 'Операция', render: (t: TypeRow) => TASK_TYPE_LABELS[t.type] },
              { key: 'tasks', header: 'Заданий', render: (t: TypeRow) => volume(t.tasks, t.expectedTasks) },
              { key: 'norm', header: 'По нормам', render: (t: TypeRow) => duration(t.normMinutes) },
              { key: 'minutes', header: 'С учётом темпа', render: (t: TypeRow) => duration(t.minutes) },
              {
                key: 'uncovered',
                header: 'Некому сделать',
                render: (t: TypeRow) =>
                  t.uncoveredMinutes >= 1 ? <Badge variant="failed">{duration(t.uncoveredMinutes)}</Badge> : 'Нет',
              },
            ]}
            data={types}
            keyExtractor={(t) => t.type}
            emptyMessage="На этот день заданий нет"
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader><h2 className={heading}>{`Кого куда поставить, ${dayLabel(day.day)}`}</h2></CardHeader>
        <CardContent>
          <Table
            caption="Рекомендуемое распределение сотрудников"
            columns={[
              { key: 'name', header: 'Сотрудник' },
              {
                key: 'coefficient',
                header: 'Личный коэффициент',
                render: (e: DayForecast['employees'][number]) => e.coefficient.toLocaleString('ru-RU'),
              },
              {
                key: 'capacity',
                header: 'Рабочее время',
                render: (e: DayForecast['employees'][number]) => duration(e.capacityMinutes),
              },
              {
                key: 'assigned',
                header: 'Уже назначено',
                render: (e: DayForecast['employees'][number]) =>
                  e.assignedTasks ? `${e.assignedTasks}, ${duration(e.projectedMinutes)}` : 'Нет',
              },
              {
                key: 'plan',
                header: 'Рекомендация',
                render: (e: DayForecast['employees'][number]) =>
                  e.plan.map((p) => `${TASK_TYPE_LABELS[p.type]} ${duration(p.minutes)}`).join(', ') || 'Свободен',
              },
            ]}
            data={day.employees}
            keyExtractor={(e) => e.userId}
            emptyMessage="На этот день смен нет. Назначьте смены на странице загрузки"
          />
          <p className={`mt-3 ${muted}`}>
            Коэффициент больше 1 — медленнее нормы склада, меньше 1 — быстрее. Рекомендация учитывает права, уже
            назначенные задания и время смены.
          </p>
        </CardContent>
      </Card>
    </>
  )
}
