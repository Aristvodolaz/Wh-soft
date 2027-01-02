'use client'

import { useState, useCallback } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import {
  useTasks, useTaskTransition, useCreateTask, useAutoAssign, useClaimTask,
} from '@/features/tasks/api/use-tasks'
import { useWarehouses } from '@/features/warehouses/api/use-warehouses'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { Role } from '@/entities/auth/types'
import { useHasRole } from '@/shared/hooks/use-permissions'
import { TasksTable } from '@/widgets/tasks/tasks-table'
import { AssignTaskForm } from '@/widgets/tasks/assign-task-form'
import { CompleteTaskForm, needsScan } from '@/widgets/tasks/complete-task-form'
import { Button } from '@/shared/ui/button'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Modal } from '@/shared/ui/modal'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { QueryError } from '@/shared/ui/query-error'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { createSchema } from './form-schema'
import { Plus, Zap, Filter, X } from 'lucide-react'
import {
  TaskType, TaskPriority, TaskStatus,
  TASK_TYPE_LABELS, TASK_PRIORITY_LABELS, TASK_STATUS_LABELS,
} from '@/entities/task/types'
import { LIST_CAP, listTotal } from '@/shared/lib/all-pages'
import type { Task } from '@/entities/task/types'

type CreateForm = z.infer<typeof createSchema>


export default function TasksPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const warehousesQuery = useWarehouses()
  const warehouses = warehousesQuery.data
  const { selectedWarehouseId, setWarehouse } = useAuthStore()
  const canManage = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  const transitions = useTaskTransition()
  const createTask = useCreateTask()
  const autoAssign = useAutoAssign()
  const claimTask = useClaimTask()
  const [createOpen, setCreateOpen] = useState(false)
  const [cancelTarget, setCancelTarget] = useState<Task | null>(null)
  const [assignTarget, setAssignTarget] = useState<Task | null>(null)

  const [finishing, setFinishing] = useState<Task | null>(null)

  // URL-driven filters
  const statusFilter = searchParams.get('status') as TaskStatus | null
  const priorityFilter = searchParams.get('priority') as TaskPriority | null
  const typeFilter = searchParams.get('type') as TaskType | null

  const setParam = useCallback((key: string, value: string | null) => {
    const params = new URLSearchParams(searchParams.toString())
    if (value) params.set(key, value)
    else params.delete(key)
    router.replace(`/tasks?${params.toString()}`, { scroll: false })
  }, [router, searchParams])

  const clearFilters = () => router.replace('/tasks', { scroll: false })
  const hasFilters = statusFilter || priorityFilter || typeFilter

  const warehouseId = selectedWarehouseId ?? undefined
  const allQuery = useTasks({ warehouseId })
  // A cut list holds only the newest tasks, so the server applies the filters to all of them.
  const filters = {
    warehouseId,
    status: statusFilter ?? undefined,
    priority: priorityFilter ?? undefined,
    type: typeFilter ?? undefined,
  }
  const narrow = !!hasFilters && (allQuery.data?.length ?? 0) >= LIST_CAP
  const narrowQuery = useTasks(filters, narrow)
  const tasksQuery = narrow ? narrowQuery : allQuery
  const { data: tasks, isLoading } = tasksQuery
  const failed = [warehousesQuery, tasksQuery].find((q) => q.isLoadingError)

  const filtered = (tasks ?? []).filter((t) => {
    if (statusFilter && t.status !== statusFilter) return false
    if (priorityFilter && t.priority !== priorityFilter) return false
    if (typeFilter && t.type !== typeFilter) return false
    return true
  })

  const createForm = useForm<z.input<typeof createSchema>, unknown, CreateForm>({
    resolver: zodResolver(createSchema),
    defaultValues: {
      warehouseId: selectedWarehouseId ?? '',
      priority: TaskPriority.NORMAL,
      type: TaskType.PICK,
    },
  })

  const onSubmit = (data: CreateForm) => {
    createTask.mutate(data, { onSuccess: () => { setCreateOpen(false); createForm.reset() } })
  }

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">Задачи</h1>
          <p className="text-sm text-neutral-500 mt-0.5">
            {!failed && (narrow ? `Показано: ${listTotal(filtered.length)}` : `Показано: ${filtered.length} из ${listTotal(tasks?.length ?? 0)}`)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {warehouses && warehouses.length > 0 && (
            <Select
              value={selectedWarehouseId ?? ''}
              onChange={(e) => setWarehouse(e.target.value)}
              aria-label="Склад"
              className="w-48"
            >
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </Select>
          )}
          {canManage && selectedWarehouseId && (
            <Button
              write
              variant="secondary"
              size="sm"
              onClick={() => autoAssign.mutate({ warehouseId: selectedWarehouseId })}
              loading={autoAssign.isPending}
            >
              <Zap className="h-4 w-4" />
              Авто-назначение
            </Button>
          )}
          {canManage && (
            <Button write onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" />
              Создать задачу
            </Button>
          )}
        </div>
      </div>

      {/* Filter bar */}
      <div className="flex items-center gap-3 flex-wrap">
        <Filter className="h-4 w-4 text-neutral-400 shrink-0" />
        <Select
          aria-label="Статус"
          value={statusFilter ?? ''}
          onChange={(e) => setParam('status', e.target.value || null)}
          className="w-40"
        >
          <option value="">Все статусы</option>
          {Object.values(TaskStatus).map((s) => (
            <option key={s} value={s}>{TASK_STATUS_LABELS[s]}</option>
          ))}
        </Select>
        <Select
          aria-label="Приоритет"
          value={priorityFilter ?? ''}
          onChange={(e) => setParam('priority', e.target.value || null)}
          className="w-40"
        >
          <option value="">Все приоритеты</option>
          {Object.values(TaskPriority).map((p) => (
            <option key={p} value={p}>{TASK_PRIORITY_LABELS[p]}</option>
          ))}
        </Select>
        <Select
          aria-label="Тип"
          value={typeFilter ?? ''}
          onChange={(e) => setParam('type', e.target.value || null)}
          className="w-44"
        >
          <option value="">Все типы</option>
          {Object.values(TaskType).map((t) => (
            <option key={t} value={t}>{TASK_TYPE_LABELS[t]}</option>
          ))}
        </Select>
        {hasFilters && (
          <Button variant="ghost" size="sm" onClick={clearFilters}>
            <X className="h-3.5 w-3.5" />
            Сбросить
          </Button>
        )}
      </div>

      {failed ? (
        <QueryError query={failed} />
      ) : (
        <TasksTable
          tasks={filtered}
          filters={filters}
          loading={isLoading}
          readOnly={!canManage}
          onStart={(t: Task) => transitions.start.mutate(t.id)}
          onComplete={(t: Task) => (needsScan(t) ? setFinishing(t) : transitions.complete.mutate({ id: t.id }))}
          onCancel={setCancelTarget}
          onAssign={(t: Task) => setAssignTarget(t)}
          onClaim={(t: Task) => claimTask.mutate(t.id)}
        />
      )}

      {/* Create Task Modal */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Новая задача">
        <form onSubmit={createForm.handleSubmit(onSubmit)} className="p-6 space-y-4">
          <Select label="Склад" required error={createForm.formState.errors.warehouseId?.message} {...createForm.register('warehouseId')}>
            <option value="">Выберите склад</option>
            {warehouses?.map((w) => (
              <option key={w.id} value={w.id}>{w.name}</option>
            ))}
          </Select>
          <Select label="Тип задачи" {...createForm.register('type')}>
            {/* A shipment belongs to an order and this form has none: such a task could never be finished. */}
            {Object.values(TaskType).filter((t) => t !== TaskType.SHIP).map((t) => (
              <option key={t} value={t}>{TASK_TYPE_LABELS[t]}</option>
            ))}
          </Select>
          <Input
            label="Название"
            placeholder="Сборка заказа SO-2847"
            error={createForm.formState.errors.title?.message}
            required
            {...createForm.register('title')}
          />
          <Select label="Приоритет" {...createForm.register('priority')}>
            {Object.values(TaskPriority).map((p) => (
              <option key={p} value={p}>{TASK_PRIORITY_LABELS[p]}</option>
            ))}
          </Select>
          <Input label="Срок выполнения" type="datetime-local" {...createForm.register('dueAt')} />
          <div className="flex justify-end gap-3 pt-2">
            <Button variant="secondary" type="button" onClick={() => setCreateOpen(false)}>
              Отмена
            </Button>
            <Button write type="submit" loading={createTask.isPending}>Создать</Button>
          </div>
        </form>
      </Modal>

      <ConfirmDialog
        open={!!cancelTarget}
        onClose={() => setCancelTarget(null)}
        onConfirm={() => cancelTarget && transitions.cancel.mutate(cancelTarget.id)}
        title="Отменить задачу?"
        confirmLabel="Отменить задачу"
        danger
      >
        «{cancelTarget?.title}»: вернуть отменённую задачу в работу нельзя.
      </ConfirmDialog>

      {finishing && <CompleteTaskForm task={finishing} onClose={() => setFinishing(null)} />}

      {/* Assign Task Modal */}
      <Modal
        open={!!assignTarget}
        onClose={() => setAssignTarget(null)}
        title={`Назначить — ${assignTarget?.title ?? ''}`}
      >
        {assignTarget && <AssignTaskForm key={assignTarget.id} task={assignTarget} onClose={() => setAssignTarget(null)} />}
      </Modal>
    </div>
  )
}
