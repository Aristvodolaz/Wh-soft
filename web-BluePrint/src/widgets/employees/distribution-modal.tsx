'use client'

import { useState } from 'react'
import { UserCheck } from 'lucide-react'
import { TASK_PRIORITY_LABELS, TASK_TYPE_LABELS } from '@/entities/task/types'
import {
  useApplyDistribution, useDistribution, type DistributionProposal, type DistributionTask, type StaffLoad,
} from '@/features/employees/api/use-workload'
import { Button } from '@/shared/ui/button'
import { EmptyState } from '@/shared/ui/empty-state'
import { Modal } from '@/shared/ui/modal'
import { Pagination } from '@/shared/ui/pagination'
import { QueryError } from '@/shared/ui/query-error'
import { Select } from '@/shared/ui/select'
import { Skeleton } from '@/shared/ui/skeleton'
import { Table } from '@/shared/ui/table'
import { duration } from './format'

const muted = 'text-sm text-[color:var(--ds-color-text-secondary)]'
const heading = 'text-base font-semibold text-[color:var(--ds-color-text-primary)]'
const PAGE = 25

const REASONS: Record<NonNullable<DistributionTask['reason']>, string> = {
  NO_RIGHT: 'Ни у кого на смене нет права на это задание',
  NO_TIME: 'У подходящих людей не осталось времени до конца смены',
}

export function DistributionModal({ warehouseId, onClose }: { warehouseId: string; onClose: () => void }) {
  const query = useDistribution(warehouseId)
  return (
    <Modal open onClose={onClose} title="Распределить свободные задания" size="lg" className="max-w-5xl">
      {query.isError ? (
        <QueryError query={query} />
      ) : query.data && !query.isFetching ? (
        <Proposal
          key={query.data.generatedAt}
          proposal={query.data}
          warehouseId={warehouseId}
          onRefresh={() => query.refetch()}
          onClose={onClose}
        />
      ) : (
        <div className="p-6" role="status" aria-label="Загрузка"><Skeleton className="h-64 w-full" /></div>
      )}
    </Modal>
  )
}

function Proposal({ proposal, warehouseId, onRefresh, onClose }: {
  proposal: DistributionProposal
  warehouseId: string
  onRefresh: () => unknown
  onClose: () => void
}) {
  const { employees, tasks, freeTasks } = proposal
  const apply = useApplyDistribution(warehouseId)
  /** Only what the manager changed; '' leaves the task free. */
  const [changed, setChanged] = useState<Record<string, string>>({})
  const [page, setPage] = useState(1)
  const ownerOf = (t: DistributionTask) => changed[t.id] ?? t.userId ?? ''

  const given = new Map<string, DistributionTask[]>()
  for (const t of tasks) {
    const owner = ownerOf(t)
    if (owner) given.set(owner, [...(given.get(owner) ?? []), t])
  }
  const total = [...given.values()].reduce((s, list) => s + list.length, 0)
  const after = (e: StaffLoad) =>
    e.queuedMinutes + (given.get(e.userId) ?? []).reduce((s, t) => s + t.normMinutes * e.coefficient, 0)

  if (!tasks.length || !employees.length)
    return (
      <EmptyState
        title={tasks.length ? 'Сейчас никого нет на смене' : 'Свободных заданий нет'}
        description={tasks.length ? 'Назначьте смены: задания распределяются между теми, кто работает сейчас' : undefined}
        action={<Button variant="secondary" onClick={onClose}>Закрыть</Button>}
      />
    )

  return (
    <div className="max-h-[75vh] space-y-6 overflow-y-auto p-6">
      <p className={muted}>
        {'Это предложение. Задания получат исполнителей только после кнопки «Назначить». '}
        {freeTasks > tasks.length &&
          `Показаны самые срочные ${tasks.length} из ${freeTasks}: остальные распределите следующим шагом.`}
      </p>
      <section className="space-y-2">
        <h3 className={heading}>Загрузка сотрудников</h3>
        <Table
          caption="Загрузка сотрудников"
          columns={[
            { key: 'name', header: 'Сотрудник' },
            { key: 'tasks', header: 'Задач сейчас' },
            { key: 'more', header: 'Добавится', render: (e: StaffLoad) => given.get(e.userId)?.length ?? 0 },
            { key: 'before', header: 'Работы сейчас', render: (e: StaffLoad) => duration(e.queuedMinutes) },
            {
              key: 'after',
              header: 'Станет',
              render: (e: StaffLoad) => {
                const minutes = after(e)
                const left = e.capacityMinutes ?? 0
                return (
                  <>
                    {duration(minutes)}
                    <p className={muted}>
                      {minutes > left ? `Не успеет: до конца смены ${duration(left)}` : `из ${duration(left)}`}
                    </p>
                  </>
                )
              },
            },
          ]}
          data={employees}
          keyExtractor={(e) => e.userId}
        />
      </section>
      <section className="space-y-2">
        <h3 className={heading}>Задания, самые срочные первыми</h3>
        <Table
          caption="Задания"
          columns={[
            {
              key: 'title',
              header: 'Задание',
              render: (t: DistributionTask) => (
                <>
                  {t.title}
                  <p className={muted}>{`${TASK_TYPE_LABELS[t.type]} · норма ${duration(t.normMinutes)}`}</p>
                </>
              ),
            },
            { key: 'priority', header: 'Приоритет', render: (t: DistributionTask) => TASK_PRIORITY_LABELS[t.priority] },
            {
              key: 'dueAt',
              header: 'Срок',
              render: (t: DistributionTask) =>
                t.dueAt
                  ? new Date(t.dueAt).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })
                  : '—',
            },
            {
              key: 'owner',
              header: 'Исполнитель',
              render: (t: DistributionTask) => (
                <div className="min-w-48">
                  <Select
                    aria-label={`Исполнитель: ${t.title}`}
                    value={ownerOf(t)}
                    onChange={(e) => setChanged((c) => ({ ...c, [t.id]: e.target.value }))}
                    helperText={!ownerOf(t) && t.reason ? REASONS[t.reason] : undefined}
                  >
                    <option value="">Не назначать</option>
                    {employees
                      .filter((e) => e.allowedTypes.includes(t.type))
                      .map((e) => <option key={e.userId} value={e.userId}>{e.name}</option>)}
                  </Select>
                </div>
              ),
            },
          ]}
          data={tasks.slice((page - 1) * PAGE, page * PAGE)}
          keyExtractor={(t) => t.id}
        />
        {tasks.length > PAGE && <Pagination page={page} total={tasks.length} pageSize={PAGE} onPageChange={setPage} />}
      </section>
      <div className="flex flex-wrap justify-end gap-3">
        <Button variant="secondary" onClick={onClose}>Отмена</Button>
        <Button variant="secondary" onClick={onRefresh}>Пересчитать</Button>
        <Button
          write
          disabled={!total}
          loading={apply.isPending}
          onClick={() =>
            apply.mutate(
              [...given].map(([userId, list]) => ({ userId, taskIds: list.map((t) => t.id) })),
              // A refusal means the proposal is out of date: show a new one.
              { onSuccess: onClose, onError: () => onRefresh() },
            )
          }
        >
          <UserCheck aria-hidden className="h-4 w-4" /> {`Назначить: ${total}`}
        </Button>
      </div>
    </div>
  )
}
