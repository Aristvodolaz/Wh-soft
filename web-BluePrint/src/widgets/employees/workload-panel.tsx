'use client'

import { AlertTriangle, ClipboardList, Hourglass, Users } from 'lucide-react'
import { TASK_TYPE_LABELS } from '@/entities/task/types'
import type { EmployeeLive, LoadAlert, Performance, WorkforceLive } from '@/features/employees/api/use-workload'
import { Badge } from '@/shared/ui/badge'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { KpiCard } from '@/shared/ui/kpi-card'
import { Table } from '@/shared/ui/table'

const muted = 'text-sm text-[color:var(--ds-color-text-secondary)]'
const heading = 'text-lg font-semibold text-[color:var(--ds-color-text-primary)]'

const time = (iso: string) => new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })
const percent = (value: number | null) => (value === null ? '—' : `${value}%`)
function duration(minutes: number): string {
  if (minutes < 60) return `${minutes} мин`
  return minutes % 60 ? `${Math.floor(minutes / 60)} ч ${minutes % 60} мин` : `${minutes / 60} ч`
}

const ALERTS: Record<LoadAlert, { variant: 'failed' | 'pending' | 'in-progress'; label: (e: EmployeeLive) => string }> = {
  OVERLOAD: { variant: 'failed', label: () => 'Перегрузка' },
  UNDERLOAD: { variant: 'in-progress', label: () => 'Недогрузка' },
  IDLE: { variant: 'pending', label: (e) => `Без задачи ${duration(e.idleMinutes ?? 0)}` },
}

const LIVE_COLUMNS = [
  {
    key: 'name',
    header: 'Сотрудник',
    render: (e: EmployeeLive) => (
      <>
        {e.name}
        <p className={muted}>{e.shiftEnd ? `Смена до ${time(e.shiftEnd)}` : 'Вне смены'}</p>
      </>
    ),
  },
  {
    key: 'alerts',
    header: 'Внимание',
    render: (e: EmployeeLive) => (
      <div className="flex flex-wrap gap-1">
        {e.alerts.map((a) => (
          <Badge key={a} variant={ALERTS[a].variant}>{ALERTS[a].label(e)}</Badge>
        ))}
        {e.shiftEnd && !e.alerts.length && <Badge variant="active">В норме</Badge>}
      </div>
    ),
  },
  {
    key: 'current',
    header: 'Сейчас',
    render: (e: EmployeeLive) =>
      e.current ? (
        <div className="min-w-40">
          {e.current.title}
          <p className={muted}>
            {`${TASK_TYPE_LABELS[e.current.type]} · ${duration(e.current.minutes)}, норма ${duration(e.current.normMinutes)}`}
          </p>
        </div>
      ) : (
        'Нет задачи'
      ),
  },
  { key: 'queue', header: 'В очереди' },
  { key: 'loadPct', header: 'Загрузка', render: (e: EmployeeLive) => percent(e.loadPct) },
  {
    key: 'shift',
    header: 'За смену',
    render: (e: EmployeeLive) => (
      <>
        {`Выполнено: ${e.shift.completed}`}
        {e.shift.factMinutes > 0 && (
          <p className={muted}>{`${duration(e.shift.factMinutes)}, норма ${duration(e.shift.normMinutes)}`}</p>
        )}
      </>
    ),
  },
]

type Rated = Performance & { userId: string; name: string }
const RATING_COLUMNS = [
  { key: 'name', header: 'Сотрудник' },
  { key: 'completed', header: 'Выполнено' },
  { key: 'speedPct', header: 'Скорость', render: (r: Rated) => percent(r.speedPct) },
  { key: 'qualityPct', header: 'Без ошибок', render: (r: Rated) => percent(r.qualityPct) },
]

export function WorkloadPanel({ live }: { live: WorkforceLive }) {
  const onShift = live.employees.filter((e) => e.shiftEnd)
  const having = (alert: LoadAlert) => onShift.filter((e) => e.alerts.includes(alert)).length
  const overloaded = having('OVERLOAD')
  const idle = having('IDLE')
  const rows = [...live.employees].sort((a, b) => b.alerts.length - a.alerts.length)
  const shiftRating = onShift
    .filter((e) => e.shift.completed + e.shift.failed > 0)
    .map((e) => ({ userId: e.userId, name: e.name, ...e.shift }))
    .sort((a, b) => (b.speedPct ?? 0) - (a.speedPct ?? 0))
  return (
    <>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard title="На смене" value={onShift.length} icon={<Users aria-hidden className="h-5 w-5" />} />
        <KpiCard
          title="Перегружены"
          value={overloaded}
          icon={<AlertTriangle aria-hidden className="h-5 w-5" />}
          accent={overloaded ? 'danger' : 'none'}
        />
        <KpiCard
          title="Долго без задачи"
          value={idle}
          icon={<Hourglass aria-hidden className="h-5 w-5" />}
          accent={idle ? 'warning' : 'none'}
        />
        <KpiCard
          title="Задачи без исполнителя"
          value={live.unassignedTasks}
          icon={<ClipboardList aria-hidden className="h-5 w-5" />}
        />
      </div>
      <Card>
        <CardHeader className="flex flex-wrap items-center justify-between gap-3">
          <h2 className={heading}>Сотрудники сейчас</h2>
          <span className={muted}>{`Обновлено в ${time(live.generatedAt)}`}</span>
        </CardHeader>
        <CardContent>
          <Table
            caption="Сотрудники сейчас"
            columns={LIVE_COLUMNS}
            data={rows}
            keyExtractor={(e) => e.userId}
            emptyMessage="Сейчас никого нет на смене. Назначьте смену, чтобы видеть загрузку"
          />
          <p className={`mt-3 ${muted}`}>
            {live.offShiftTasks > 0 && `Не начатых задач у сотрудников вне смены: ${live.offShiftTasks}. `}
            Загрузка — время на задачи до конца смены относительно оставшегося рабочего времени.
          </p>
        </CardContent>
      </Card>
      {[
        { title: 'Рейтинг за смену', rows: shiftRating },
        { title: 'Рейтинг за 30 дней', rows: live.rating },
      ].map((r) => (
        <Card key={r.title}>
          <CardHeader><h2 className={heading}>{r.title}</h2></CardHeader>
          <CardContent>
            <Table
              caption={r.title}
              columns={RATING_COLUMNS}
              data={r.rows}
              keyExtractor={(x) => x.userId}
              emptyMessage="Выполненных задач пока нет"
            />
          </CardContent>
        </Card>
      ))}
      <p className={muted}>
        Скорость выше 100% — быстрее нормы склада. Рейтинг за 30 дней обновляется раз в 10 минут.
      </p>
    </>
  )
}
