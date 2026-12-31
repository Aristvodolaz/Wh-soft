'use client'

import { useState } from 'react'
import { isAxiosError } from 'axios'
import { CheckCircle, Clock, Gauge, XCircle } from 'lucide-react'
import { TASK_TYPE_LABELS } from '@/entities/task/types'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { useEmployeeCard, type CardResult, type EmployeeCard } from '@/features/employees/api/use-workload'
import { useWarehouses } from '@/features/warehouses/api/use-warehouses'
import { Badge } from '@/shared/ui/badge'
import { EmptyState } from '@/shared/ui/empty-state'
import { KpiCard } from '@/shared/ui/kpi-card'
import { QueryError } from '@/shared/ui/query-error'
import { Select } from '@/shared/ui/select'
import { Skeleton } from '@/shared/ui/skeleton'
import { Table } from '@/shared/ui/table'
import { dayLabel, duration, percent } from './format'

const muted = 'text-sm text-[color:var(--ds-color-text-secondary)]'
const heading = 'text-base font-semibold text-[color:var(--ds-color-text-primary)]'
const PERIODS = [7, 30, 90]
const FEW = 'Мало данных'

const speed = (r: CardResult) => (r.speedPct === null ? (r.completed ? FEW : '—') : percent(r.speedPct))
const names = (list: Array<{ name: string }>) => list.map((w) => w.name).join(', ')

const RESULT_COLUMNS = [
  { key: 'completed', header: 'Выполнено' },
  { key: 'failed', header: 'Провалено' },
  { key: 'speedPct', header: 'Скорость к норме', render: speed },
]

/** `fallback` is shown when the plan has no workforce module. */
export function EmployeeCardPanel({ employeeId, fallback }: { employeeId: string; fallback: React.ReactNode }) {
  const selected = useAuthStore((s) => s.selectedWarehouseId)
  const warehouses = useWarehouses().data
  const [picked, setPicked] = useState<string | null>(null)
  const [days, setDays] = useState(30)
  const warehouseId = picked ?? selected ?? warehouses?.[0]?.id ?? ''
  const query = useEmployeeCard(warehouseId, employeeId, days)

  if (isAxiosError(query.error) && query.error.response?.status === 403) return <>{fallback}</>
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <Select id="card-warehouse" label="Склад" value={warehouseId} onChange={(e) => setPicked(e.target.value)}>
          {warehouses?.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </Select>
        <Select id="card-days" label="Период" value={days} onChange={(e) => setDays(Number(e.target.value))}>
          {PERIODS.map((d) => <option key={d} value={d}>{`${d} дней`}</option>)}
        </Select>
      </div>
      {warehouses?.length === 0 ? (
        <EmptyState title="Складов пока нет" />
      ) : query.isError ? (
        <QueryError query={query} />
      ) : query.data ? (
        <Details card={query.data} />
      ) : (
        <Skeleton className="h-64 w-full" />
      )}
    </div>
  )
}

function Details({ card }: { card: EmployeeCard }) {
  const { total, coefficient, currentShift, nextShift } = card
  const at = (iso: string) =>
    new Date(iso).toLocaleString('ru-RU', {
      timeZone: card.timeZone, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit',
    })
  const span = (s: { startsAt: string; endsAt: string }) => `${at(s.startsAt)} – ${at(s.endsAt)}`
  const facts: Array<[string, React.ReactNode]> = [
    ['Статус', <Badge key="s" variant={card.isActive ? 'active' : 'cancelled'}>{card.isActive ? 'Активен' : 'Отключён'}</Badge>],
    ['Доступ к складам', card.access ? names(card.access) || 'Нет' : 'Все склады'],
    ['Получает задания на складах', names(card.attached) || 'Не привязан ни к одному'],
    ['Текущая смена', currentShift ? `${span(currentShift)}, выполнено: ${currentShift.completed}` : 'Сейчас не на смене'],
    ['Следующая смена', nextShift ? span(nextShift) : 'Не назначена'],
    [
      'Личный коэффициент',
      coefficient
        ? `${coefficient.value.toLocaleString('ru-RU')} (заданий: ${coefficient.tasksUsed}, смен: ${coefficient.shiftsUsed})`
        : FEW,
    ],
    ...(card.rejectedOperations === null
      ? []
      : [['Отклонено операций терминала, все склады', card.rejectedOperations] as [string, React.ReactNode]]),
  ]
  return (
    <>
      <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
        {facts.map(([label, value]) => (
          <div key={label}>
            <dt className={muted}>{label}</dt>
            <dd className="font-medium text-[color:var(--ds-color-text-primary)]">{value}</dd>
          </div>
        ))}
      </dl>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <KpiCard title="Выполнено заданий" value={total.completed} icon={<CheckCircle aria-hidden className="h-5 w-5" />} />
        <KpiCard
          title="Провалено заданий"
          value={total.failed}
          icon={<XCircle aria-hidden className="h-5 w-5" />}
          accent={total.failed ? 'danger' : 'none'}
        />
        <KpiCard
          title="Среднее время задания"
          value={total.avgMinutes === null ? FEW : duration(total.avgMinutes)}
          icon={<Clock aria-hidden className="h-5 w-5" />}
        />
        <KpiCard
          title="Скорость к норме"
          value={total.speedPct === null ? FEW : percent(total.speedPct)}
          icon={<Gauge aria-hidden className="h-5 w-5" />}
        />
      </div>
      <p className={muted}>
        {total.avgNormMinutes !== null && `Норма для тех же заданий: ${duration(total.avgNormMinutes)}. `}
        {`Скорость выше 100% — быстрее нормы. «${FEW}» — меньше ${card.minTimedTasks} выполненных заданий с известным временем.`}
      </p>
      <section className="space-y-2">
        <h3 className={heading}>По операциям</h3>
        <Table
          caption="Показатели по операциям"
          columns={[
            { key: 'type', header: 'Операция', render: (r: EmployeeCard['byType'][number]) => TASK_TYPE_LABELS[r.type] },
            ...RESULT_COLUMNS,
            {
              key: 'avg',
              header: 'Среднее и норма',
              render: (r: EmployeeCard['byType'][number]) =>
                r.avgMinutes === null || r.avgNormMinutes === null
                  ? FEW
                  : `${duration(r.avgMinutes)}, норма ${duration(r.avgNormMinutes)}`,
            },
          ]}
          data={card.byType}
          keyExtractor={(r) => r.type}
          emptyMessage="За период заданий нет"
        />
      </section>
      <section className="space-y-2">
        <h3 className={heading}>Динамика по неделям</h3>
        <Table
          caption="Динамика по неделям"
          columns={[
            { key: 'week', header: 'Неделя с', render: (r: EmployeeCard['weeks'][number]) => dayLabel(r.week) },
            ...RESULT_COLUMNS,
          ]}
          data={[...card.weeks].reverse()}
          keyExtractor={(r) => r.week}
        />
      </section>
      <section className="space-y-2">
        <h3 className={heading}>История смен</h3>
        <Table
          caption="История смен"
          columns={[
            { key: 'time', header: 'Смена', render: (r: EmployeeCard['shifts'][number]) => span(r) },
            ...RESULT_COLUMNS,
          ]}
          data={card.shifts}
          keyExtractor={(r) => r.id}
          emptyMessage="За период смен не было"
        />
      </section>
    </>
  )
}
