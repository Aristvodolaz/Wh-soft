'use client'

import { useState } from 'react'
import { Table } from '@/shared/ui/table'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { SearchInput } from '@/shared/ui/search-input'
import { ListSearchNote } from '@/shared/ui/list-search-note'
import { useListSearch } from '@/shared/lib/use-list-search'
import { tasksApi } from '@/features/tasks/api/tasks-api'
import { taskKeys, type TaskFilters } from '@/features/tasks/api/use-tasks'
import { TableSkeleton } from '@/shared/ui/skeleton'
import { EmptyState } from '@/shared/ui/empty-state'
import { Card } from '@/shared/ui/card'
import type { Task } from '@/entities/task/types'
import {
  TaskStatus,
  TaskPriority,
  TASK_STATUS_LABELS,
  TASK_TYPE_LABELS,
  TASK_PRIORITY_LABELS,
} from '@/entities/task/types'
import { formatDateTime } from '@/shared/lib/format'
import { Play, CheckCircle, XCircle, UserCheck, HandMetal } from 'lucide-react'

const STATUS_BADGE: Record<TaskStatus, 'active' | 'pending' | 'in-progress' | 'completed' | 'cancelled' | 'failed' | 'draft'> = {
  [TaskStatus.PENDING]: 'pending',
  [TaskStatus.ASSIGNED]: 'pending',
  [TaskStatus.IN_PROGRESS]: 'in-progress',
  [TaskStatus.COMPLETED]: 'completed',
  [TaskStatus.FAILED]: 'failed',
  [TaskStatus.CANCELLED]: 'cancelled',
}

const PRIORITY_COLORS: Record<TaskPriority, string> = {
  [TaskPriority.LOW]: 'text-neutral-400',
  [TaskPriority.NORMAL]: 'text-neutral-600 dark:text-neutral-300',
  [TaskPriority.HIGH]: 'text-[color:var(--ds-color-status-warning-text)] font-medium',
  [TaskPriority.URGENT]: 'text-[color:var(--ds-color-status-danger-text)] font-bold',
}

interface TasksTableProps {
  tasks?: Task[]
  /** What `tasks` were chosen by: the server search keeps to the same. */
  filters?: TaskFilters
  loading?: boolean
  onStart?: (task: Task) => void
  onComplete?: (task: Task) => void
  readOnly?: boolean
  onCancel?: (task: Task) => void
  onAssign?: (task: Task) => void
  onClaim?: (task: Task) => void
}

export function TasksTable({ tasks = [], filters, loading, readOnly, onStart, onComplete, onCancel, onAssign, onClaim }: TasksTableProps) {
  const [search, setSearch] = useState('')

  const { rows: filtered, server } = useListSearch(
    tasks,
    search,
    (t, q) => t.title.toLowerCase().includes(q) || t.id.toLowerCase().includes(q),
    { key: taskKeys.list(filters), load: (page) => tasksApi.list({ ...filters, ...page }) },
  )

  const columns = [
    {
      key: 'title' as const,
      header: 'Задача',
      render: (row: Task) => (
        <div>
          <p className="font-medium text-neutral-900 dark:text-neutral-100">{row.title}</p>
          <p className="text-xs text-neutral-400">{TASK_TYPE_LABELS[row.type]}</p>
        </div>
      ),
    },
    {
      key: 'priority' as const,
      header: 'Приоритет',
      render: (row: Task) => (
        <span className={`text-sm ${PRIORITY_COLORS[row.priority]}`}>
          {TASK_PRIORITY_LABELS[row.priority]}
        </span>
      ),
    },
    {
      key: 'status' as const,
      header: 'Статус',
      render: (row: Task) => (
        <Badge variant={STATUS_BADGE[row.status]}>
          {TASK_STATUS_LABELS[row.status]}
        </Badge>
      ),
    },
    {
      key: 'dueAt' as const,
      header: 'Срок',
      render: (row: Task) =>
        row.dueAt ? (
          <span className="text-sm text-neutral-500">{formatDateTime(row.dueAt)}</span>
        ) : (
          <span className="text-neutral-400">—</span>
        ),
    },
    {
      key: 'id' as const,
      header: 'Действия',
      render: (row: Task) => (
        <div className="flex items-center gap-1">
          {row.status === TaskStatus.PENDING && onClaim && (
            <Button write variant="ghost" size="icon-sm" title="Забронировать на себя" aria-label={`Забронировать на себя: ${row.title}`} onClick={() => onClaim(row)}>
              <HandMetal className="h-4 w-4 text-warning-600" />
            </Button>
          )}
          {row.status === TaskStatus.PENDING && onAssign && (
            <Button write variant="ghost" size="icon-sm" title="Назначить сотруднику" aria-label={`Назначить сотруднику: ${row.title}`} onClick={() => onAssign(row)}>
              <UserCheck className="h-4 w-4 text-primary-600" />
            </Button>
          )}
          {row.status === TaskStatus.ASSIGNED && (
            <Button write variant="ghost" size="icon-sm" title="Начать" aria-label={`Начать: ${row.title}`} onClick={() => onStart?.(row)}>
              <Play className="h-4 w-4 text-primary-600" />
            </Button>
          )}
          {row.status === TaskStatus.IN_PROGRESS && (
            <Button write variant="ghost" size="icon-sm" title="Завершить" aria-label={`Завершить: ${row.title}`} onClick={() => onComplete?.(row)}>
              <CheckCircle className="h-4 w-4 text-success-600" />
            </Button>
          )}
          {[TaskStatus.PENDING, TaskStatus.ASSIGNED, TaskStatus.IN_PROGRESS].includes(row.status) && (
            <Button write variant="ghost" size="icon-sm" title="Отменить" aria-label={`Отменить: ${row.title}`} onClick={() => onCancel?.(row)}>
              <XCircle className="h-4 w-4 text-danger-500" />
            </Button>
          )}
        </div>
      ),
    },
  ]

  if (readOnly) columns.pop()

  return (
    <Card>
      <div className="px-4 py-3 border-b border-neutral-100 dark:border-neutral-700">
        <SearchInput
          value={search}
          onChange={setSearch}
          placeholder="Поиск по задачам..."
          className="max-w-sm"
        />
        <ListSearchNote server={server} />
      </div>
      {loading || (server.isLoading && !filtered.length) ? (
        <TableSkeleton rows={10} cols={5} />
      ) : !filtered.length ? (
        <EmptyState title="Задачи не найдены" />
      ) : (
        <Table
          columns={columns}
          data={filtered}
          keyExtractor={(t) => t.id}
        />
      )}
    </Card>
  )
}
