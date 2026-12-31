'use client'

import { useState, useCallback, useMemo } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { roleFromServer, type EmployeeProfile } from '@/features/employees/store/employee-store'
import { employeesApi } from '@/features/employees/api/employees-api'
import { useUsers, userKeys } from '@/features/users/api/use-users'
import type { TenantUser } from '@/features/users/api/users-api'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { isAxiosError } from 'axios'
import { useEmployeeKpi } from '@/features/analytics/api/use-analytics'
import { useWarehouses } from '@/features/warehouses/api/use-warehouses'
import { useTasks, useAssignTask } from '@/features/tasks/api/use-tasks'
import { Card, CardHeader, CardContent } from '@/shared/ui/card'
import { KpiCard } from '@/shared/ui/kpi-card'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { Button } from '@/shared/ui/button'
import { Badge } from '@/shared/ui/badge'
import { Modal } from '@/shared/ui/modal'
import { Skeleton, TableSkeleton } from '@/shared/ui/skeleton'
import { EmptyState } from '@/shared/ui/empty-state'
import { QueryError } from '@/shared/ui/query-error'
import { Table } from '@/shared/ui/table'
import { EmployeeCardPanel } from '@/widgets/employees/employee-card-panel'
import { StaffOptions } from '@/widgets/employees/staff-options'
import { useWorkload } from '@/features/employees/api/use-workload'
import { AssignTaskForm } from '@/widgets/tasks/assign-task-form'
import { WarehouseAccessForm } from '@/widgets/employees/warehouse-access-form'
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from 'recharts'
import {
  Users, Search, CheckCircle, XCircle, Clock, Target,
  Plus, Pencil, Trash2, BarChart2, ListTodo, UserCircle,
  X, Zap, ClipboardList, Shuffle, Copy, Check, Warehouse,
} from 'lucide-react'
import { formatDate } from '@/shared/lib/format'
import type { EmployeeKpi } from '@/entities/analytics/types'

// Backend returns byType as { PICK: n, ... }; MSW may return [{ type, completed, failed }]
function kpiByTypeToRows(byType: EmployeeKpi['byType'] | undefined) {
  if (!byType) return [] as { type: string; completed: number; failed: number }[]
  if (Array.isArray(byType)) {
    return byType.map((t) => ({
      type: t.type,
      completed: t.completed,
      failed: t.failed,
    }))
  }
  return Object.entries(byType).map(([type, completed]) => ({
    type,
    completed: Number(completed) || 0,
    failed: 0,
  }))
}
import { Role } from '@/entities/auth/types'
import { TASK_TYPE_LABELS, TaskStatus } from '@/entities/task/types'
import type { Task } from '@/entities/task/types'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { employeeSchema } from './form-schema'
import toast from 'react-hot-toast'

// ─── helpers ─────────────────────────────────────────────────────────────────

function pad2(n: number) { return String(n).padStart(2, '0') }
function toDateStr(d: Date) {
  return [d.getFullYear(), pad2(d.getMonth() + 1), pad2(d.getDate())].join('-')
}

const ROLE_LABELS: Record<Role, string> = {
  [Role.SUPER_ADMIN]: 'Супер-Админ',
  [Role.WAREHOUSE_ADMIN]: 'Адм. склада',
  [Role.MANAGER]: 'Менеджер',
  [Role.WORKER]: 'Рабочий',
  [Role.ANALYST]: 'Аналитик',
}

const ROLE_BADGE: Record<Role, 'active' | 'pending' | 'in-progress' | 'default'> = {
  [Role.SUPER_ADMIN]: 'active',
  [Role.WAREHOUSE_ADMIN]: 'active',
  [Role.MANAGER]: 'in-progress',
  [Role.WORKER]: 'pending',
  [Role.ANALYST]: 'default',
}

const TASK_STATUS_LABEL: Record<string, string> = {
  PENDING: 'Ожидает',
  ASSIGNED: 'Назначена',
  IN_PROGRESS: 'В работе',
  COMPLETED: 'Выполнена',
  FAILED: 'Провалена',
  CANCELLED: 'Отменена',
}

const TASK_STATUS_BADGE: Record<string, 'pending' | 'in-progress' | 'completed' | 'failed' | 'cancelled' | 'default'> = {
  PENDING: 'pending',
  ASSIGNED: 'pending',
  IN_PROGRESS: 'in-progress',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
}

// ─── Form schema ──────────────────────────────────────────────────────────────

type EmployeeForm = z.infer<typeof employeeSchema>

// ─── Sub-components ───────────────────────────────────────────────────────────

function EmployeeFormModal({
  initial,
  onSave,
  onClose,
}: {
  initial?: EmployeeProfile
  onSave: (data: EmployeeForm) => void
  onClose: () => void
}) {
  const [copied, setCopied] = useState(false)

  const form = useForm<z.input<typeof employeeSchema>, unknown, EmployeeForm>({
    resolver: zodResolver(employeeSchema),
    defaultValues: initial
      ? { ...initial }
      : { role: Role.WORKER, isActive: true },
  })

  const handleGenerateUuid = useCallback(() => {
    const newId = crypto.randomUUID()
    form.setValue('id', newId, { shouldValidate: true })
  }, [form])

  const handleCopyUuid = useCallback(() => {
    const id = form.getValues('id')
    if (!id) return
    navigator.clipboard.writeText(id).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }, [form])

  return (
    <Modal
      open
      onClose={onClose}
      title={initial ? 'Редактировать сотрудника' : 'Новый сотрудник'}
      size="lg"
    >
      <form onSubmit={form.handleSubmit(onSave)} className="p-6 space-y-4">
        <div className="grid grid-cols-2 gap-4">
          <Input
            label="Имя"
            required
            error={form.formState.errors.firstName?.message}
            {...form.register('firstName')}
          />
          <Input
            label="Фамилия"
            required
            error={form.formState.errors.lastName?.message}
            {...form.register('lastName')}
          />
        </div>

        {/* UUID field with generate / copy actions */}
        <div className="space-y-1">
          <label className="block text-sm font-medium text-neutral-700 dark:text-neutral-300">
            UUID сотрудника <span className="text-danger-500">*</span>
          </label>
          <div className="flex gap-2">
            <input
              className={[
                'flex-1 h-9 px-3 text-sm rounded-lg border bg-white dark:bg-neutral-900 text-neutral-900 dark:text-neutral-100',
                'focus:outline-none focus:ring-2 focus:ring-primary-400 focus:border-transparent',
                'placeholder:text-neutral-400 font-mono',
                initial
                  ? 'bg-neutral-50 dark:bg-neutral-800 cursor-not-allowed text-neutral-500'
                  : '',
                form.formState.errors.id
                  ? 'border-danger-400'
                  : 'border-neutral-200 dark:border-neutral-700',
              ].join(' ')}
              placeholder="xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
              disabled={!!initial}
              {...form.register('id')}
            />
            {!initial && (
              <button
                type="button"
                onClick={handleGenerateUuid}
                title="Сгенерировать UUID"
                className="inline-flex items-center gap-1.5 px-3 h-9 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 text-sm text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors whitespace-nowrap"
              >
                <Shuffle className="h-3.5 w-3.5 text-primary-500" />
                Сгенерировать
              </button>
            )}
            <button
              type="button"
              onClick={handleCopyUuid}
              title="Скопировать UUID"
              className="inline-flex items-center justify-center w-9 h-9 rounded-lg border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-900 hover:bg-neutral-50 dark:hover:bg-neutral-800 transition-colors"
            >
              {copied
                ? <Check className="h-3.5 w-3.5 text-success-500" />
                : <Copy className="h-3.5 w-3.5 text-neutral-400" />}
            </button>
          </div>
          {form.formState.errors.id && (
            <p className="text-xs text-danger-500">{form.formState.errors.id.message}</p>
          )}
          <p className="text-xs text-neutral-400">
            Должен совпадать с ID пользователя в системе, или сгенерируйте новый
          </p>
        </div>
        <Input
          label="Email"
          type="email"
          required
          error={form.formState.errors.email?.message}
          {...form.register('email')}
        />
        {!initial && (
          <Input
            label="Пароль"
            type="password"
            required
            helperText="Не короче 8 символов. Учётная запись создаётся на сервере."
            error={form.formState.errors.password?.message}
            {...form.register('password')}
          />
        )}
        <div className="grid grid-cols-2 gap-4">
          <Select id="employee-role" label="Роль" {...form.register('role')}>
            {Object.values(Role).map((r) => (
              <option key={r} value={r}>{ROLE_LABELS[r]}</option>
            ))}
          </Select>
          <Input label="Телефон" placeholder="+7 (999) 000-00-00" {...form.register('phone')} />
        </div>
        <div className="grid grid-cols-2 gap-4">
          <Input label="Дата приёма" type="date" {...form.register('hiredAt')} />
          <div className="flex items-center gap-2 pt-6">
            <input
              type="checkbox"
              id="isActive"
              className="h-4 w-4 rounded border-neutral-300 text-primary-600"
              {...form.register('isActive')}
            />
            <label htmlFor="isActive" className="text-sm text-neutral-700 dark:text-neutral-300">Активен</label>
          </div>
        </div>
        <Input
          label="Заметки"
          placeholder="Любая дополнительная информация..."
          {...form.register('notes')}
        />
        <div className="flex justify-end gap-3 pt-2">
          <Button variant="secondary" type="button" onClick={onClose}>Отмена</Button>
          <Button type="submit">{initial ? 'Сохранить' : 'Добавить'}</Button>
        </div>
      </form>
    </Modal>
  )
}

// ─── KPI Panel ────────────────────────────────────────────────────────────────

function EmployeeKpiPanel({ employeeId }: { employeeId: string }) {
  const today = new Date()
  const monthAgo = new Date(today)
  monthAgo.setDate(today.getDate() - 30)

  const [from, setFrom] = useState(toDateStr(monthAgo))
  const [to, setTo] = useState(toDateStr(today))
  const [submitted, setSubmitted] = useState({ from: toDateStr(monthAgo), to: toDateStr(today) })

  const kpiQuery = useEmployeeKpi(employeeId, submitted.from, submitted.to)
  const { data: kpi, isLoading } = kpiQuery

  const byTypeData = kpiByTypeToRows(kpi?.byType).map((t) => ({
    name: t.type,
    Выполнено: t.completed,
    Провалено: t.failed,
  }))

  // API: 0–100; mocks may use 0–1 ratio
  const accuracyPct =
    kpi?.accuracyRate != null
      ? `${(kpi.accuracyRate > 1 ? kpi.accuracyRate : kpi.accuracyRate * 100).toFixed(1)}%`
      : '—'
  const accuracyRatio =
    kpi?.accuracyRate != null
      ? kpi.accuracyRate > 1
        ? kpi.accuracyRate / 100
        : kpi.accuracyRate
      : null
  const avgMin = kpi?.avgCompletionMinutes != null
    ? Math.round(kpi.avgCompletionMinutes) + ' мин'
    : '—'

  return (
    <div className="space-y-4">
      <div className="flex items-end gap-3">
        <div className="w-40">
          <Input label="От" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </div>
        <div className="w-40">
          <Input label="До" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </div>
        <Button size="sm" onClick={() => setSubmitted({ from, to })}>
          <Search className="h-4 w-4" /> Обновить
        </Button>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <Card key={i} className="p-5">
              <Skeleton className="h-4 w-24 rounded mb-3" />
              <Skeleton className="h-9 w-16 rounded" />
            </Card>
          ))}
        </div>
      ) : kpiQuery.isLoadingError ? (
        <QueryError query={kpiQuery} />
      ) : !kpi ? (
        <EmptyState
          icon={<BarChart2 className="h-10 w-10" />}
          title="Нет данных KPI"
          description="За выбранный период задачи не найдены"
        />
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-neutral-500">
            Период:{' '}
            <span className="font-medium text-neutral-700 dark:text-neutral-300">
              {formatDate(kpi.from)} — {formatDate(kpi.to)}
            </span>
          </p>
          <div className="grid grid-cols-4 gap-4">
            <KpiCard
              title="Выполнено задач"
              value={kpi.tasksCompleted}
              icon={<CheckCircle className="h-5 w-5 text-success-500" />}
              accent="success"
            />
            <KpiCard
              title="Провалено задач"
              value={kpi.tasksFailed}
              icon={<XCircle className="h-5 w-5 text-danger-500" />}
              accent={kpi.tasksFailed > 0 ? 'danger' : 'none'}
            />
            <KpiCard
              title="Выполнено без срыва"
              value={accuracyPct}
              icon={<Target className="h-5 w-5 text-primary-500" />}
              accent={
                accuracyRatio != null && accuracyRatio >= 0.9
                  ? 'success'
                  : accuracyRatio != null && accuracyRatio < 0.7
                  ? 'danger'
                  : 'none'
              }
            />
            <KpiCard
              title="Сред. время задачи"
              value={avgMin}
              icon={<Clock className="h-5 w-5 text-neutral-400" />}
            />
          </div>
          {byTypeData.length > 0 && (
            <Card>
              <CardHeader>
                <h3 className="text-base font-semibold text-neutral-900 dark:text-neutral-100">
                  Задачи по типу
                </h3>
              </CardHeader>
              <CardContent>
                <ResponsiveContainer width="100%" height={220}>
                  <BarChart data={byTypeData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" />
                    <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                    <YAxis tick={{ fontSize: 12 }} />
                    <Tooltip />
                    <Legend />
                    <Bar dataKey="Выполнено" fill="#22C55E" radius={[4, 4, 0, 0]} />
                    <Bar dataKey="Провалено" fill="#EF4444" radius={[4, 4, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Tasks Panel ──────────────────────────────────────────────────────────────

function EmployeeTasksPanel({ employeeId }: { employeeId: string }) {
  const tasksQuery = useTasks()
  const { data: tasks, isLoading } = tasksQuery

  const myTasks = tasks?.filter((t) => t.assignedTo === employeeId) ?? []

  if (isLoading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-12 w-full rounded" />
        ))}
      </div>
    )
  }

  if (tasksQuery.isLoadingError) return <QueryError query={tasksQuery} />

  if (!myTasks.length) {
    return (
      <EmptyState
        icon={<ListTodo className="h-10 w-10" />}
        title="Задач нет"
        description="Этому сотруднику задачи не назначены"
      />
    )
  }

  return (
    <Table
      columns={[
        { key: 'title', header: 'Название' },
        {
          key: 'type',
          header: 'Тип',
          render: (r) => <span className="font-mono text-xs">{r.type}</span>,
        },
        {
          key: 'status',
          header: 'Статус',
          render: (r) => (
            <Badge variant={TASK_STATUS_BADGE[r.status] ?? 'default'} dot={false}>
              {TASK_STATUS_LABEL[r.status] ?? r.status}
            </Badge>
          ),
        },
        {
          key: 'priority',
          header: 'Приоритет',
          render: (r) => (
            <span className="text-sm">{r.priority}</span>
          ),
        },
        {
          key: 'dueAt',
          header: 'Срок',
          render: (r) => r.dueAt ? formatDate(r.dueAt) : '—',
        },
      ]}
      data={myTasks}
      keyExtractor={(r) => r.id}
    />
  )
}

// ─── Quick Assign Modal ───────────────────────────────────────────────────────

function QuickAssignModal({
  employee,
  onClose,
}: {
  employee: EmployeeProfile
  onClose: () => void
}) {
  const tasksQuery = useTasks()
  const { data: tasks, isLoading } = tasksQuery
  const assignTask = useAssignTask()
  const users = (useUsers().data ?? []).filter((u) => u.isActive)
  const [assigneeId, setAssigneeId] = useState(employee.isActive ? employee.id : '')
  const selectedWarehouseId = useAuthStore((s) => s.selectedWarehouseId)
  // Load and rights are known per warehouse; without the workforce module only names are shown.
  const staff = useWorkload(selectedWarehouseId ?? '', 15).data?.staff
  const loadOf = new Map(staff?.map((s) => [s.userId, s]))
  const refused = (t: Task) => {
    const allowed = t.warehouseId === selectedWarehouseId ? loadOf.get(assigneeId)?.allowedTypes : undefined
    return !!allowed && !allowed.includes(t.type)
  }

  const pending = (tasks ?? []).filter(
    (t) => t.status === TaskStatus.PENDING && !t.assignedTo,
  )

  const handleAssign = async (task: Task) => {
    try {
      await assignTask.mutateAsync({ taskId: task.id, userId: assigneeId })
      onClose()
    } catch {
      // toast в useAssignTask
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Назначить задачу — ${employee.firstName} ${employee.lastName}`}
      size="lg"
    >
      <div className="p-6 space-y-4">
        <Select label="Сотрудник" required value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)}>
          <option value="">Выберите сотрудника</option>
          <StaffOptions
            staff={users.map((u) => loadOf.get(u.id) ?? { userId: u.id, name: `${u.firstName} ${u.lastName}` })}
          />
        </Select>
        {isLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-12 w-full rounded" />
            ))}
          </div>
        ) : tasksQuery.isLoadingError ? (
          <QueryError query={tasksQuery} />
        ) : !pending.length ? (
          <EmptyState
            icon={<ClipboardList className="h-10 w-10" />}
            title="Нет доступных задач"
            description="Все задачи уже назначены или выполнены"
          />
        ) : (
          <Table
            columns={[
              { key: 'title', header: 'Задача' },
              {
                key: 'type',
                header: 'Тип',
                render: (t) => <span className="font-mono text-xs">{t.type}</span>,
              },
              {
                key: 'priority',
                header: 'Приоритет',
                render: (t) => <span className="text-sm">{t.priority}</span>,
              },
              {
                key: 'actions',
                header: '',
                render: (t) => (
                  <Button
                    size="xs"
                    onClick={() => handleAssign(t)}
                    disabled={!assigneeId || refused(t) || assignTask.isPending}
                    title={refused(t) ? 'Роль сотрудника не позволяет выполнить это задание' : undefined}
                  >
                    <Zap className="h-3 w-3" /> Назначить
                  </Button>
                ),
              },
            ]}
            data={pending}
            keyExtractor={(t) => t.id}
          />
        )}
        <div className="flex justify-end">
          <Button variant="secondary" onClick={onClose}>Закрыть</Button>
        </div>
      </div>
    </Modal>
  )
}

/** Сначала задача, затем сотрудник её склада. */
function AssignTaskModal({ onClose }: { onClose: () => void }) {
  const tasksQuery = useTasks()
  const pending = (tasksQuery.data ?? []).filter(
    (t) => t.status === TaskStatus.PENDING && !t.assignedTo,
  )
  const [taskId, setTaskId] = useState('')
  const task = pending.find((t) => t.id === taskId) ?? pending[0]

  return (
    <Modal open onClose={onClose} title="Назначить задачу" size="lg">
      {task ? (
        <>
          <div className="px-6 pt-6">
            <Select label="Задача" value={task.id} onChange={(e) => setTaskId(e.target.value)}>
              {pending.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} · {TASK_TYPE_LABELS[t.type]}
                </option>
              ))}
            </Select>
          </div>
          {/* Another warehouse has other staff, so the chosen person is dropped. */}
          <AssignTaskForm key={task.warehouseId} task={task} onClose={onClose} />
        </>
      ) : (
        <div className="p-6 space-y-4">
          {tasksQuery.isLoading ? (
            <Skeleton className="h-10 w-full rounded" />
          ) : tasksQuery.isLoadingError ? (
            <QueryError query={tasksQuery} />
          ) : (
            <EmptyState
              icon={<ClipboardList className="h-10 w-10" />}
              title="Нет задач в очереди"
              description="Создайте задачу или дождитесь статуса «Ожидает»"
            />
          )}
          <div className="flex justify-end">
            <Button variant="secondary" onClick={onClose}>Закрыть</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}

// ─── Employee Detail Drawer ───────────────────────────────────────────────────

type DetailTab = 'kpi' | 'tasks' | 'profile'

function EmployeeDetail({
  employee,
  onEdit,
  onAssign,
  onClose,
}: {
  employee: EmployeeProfile
  onEdit: () => void
  onAssign: () => void
  onClose: () => void
}) {
  const [tab, setTab] = useState<DetailTab>('kpi')

  const tabs: { key: DetailTab; label: string; icon: React.ReactNode }[] = [
    { key: 'kpi', label: 'Показатели', icon: <BarChart2 className="h-4 w-4" /> },
    { key: 'tasks', label: 'Задачи', icon: <ListTodo className="h-4 w-4" /> },
    { key: 'profile', label: 'Профиль', icon: <UserCircle className="h-4 w-4" /> },
  ]

  return (
    <Modal
      open
      onClose={onClose}
      title={`${employee.firstName} ${employee.lastName}`}
      size="lg"
    >
      <div className="flex flex-col h-full">
        {/* Header info */}
        <div className="px-6 py-4 border-b border-neutral-100 dark:border-neutral-700 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-full bg-primary-100 dark:bg-primary-900/30 flex items-center justify-center text-primary-600 dark:text-primary-300 font-bold text-sm">
              {employee.firstName[0]}{employee.lastName[0]}
            </div>
            <div>
              <p className="text-sm text-neutral-500">{employee.email}</p>
              <div className="flex items-center gap-2 mt-0.5">
                <Badge variant={ROLE_BADGE[employee.role]} dot={false}>
                  {ROLE_LABELS[employee.role]}
                </Badge>
                {!employee.isActive && (
                  <Badge variant="cancelled" dot={false}>Неактивен</Badge>
                )}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" onClick={onAssign}>
              <Zap className="h-3 w-3" /> Задачу
            </Button>
            <Button size="sm" variant="secondary" onClick={onEdit}>
              <Pencil className="h-3 w-3" /> Редактировать
            </Button>
          </div>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-neutral-100 dark:border-neutral-700 px-6">
          {tabs.map((t) => (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={[
                'flex items-center gap-1.5 px-4 py-3 text-sm font-medium border-b-2 -mb-px transition-colors',
                tab === t.key
                  ? 'border-primary-500 text-primary-600'
                  : 'border-transparent text-neutral-500 hover:text-neutral-700',
              ].join(' ')}
            >
              {t.icon} {t.label}
            </button>
          ))}
        </div>

        {/* Tab content */}
        <div className="p-6 overflow-y-auto max-h-[60vh]">
          {tab === 'kpi' && (
            <EmployeeCardPanel employeeId={employee.id} fallback={<EmployeeKpiPanel employeeId={employee.id} />} />
          )}
          {tab === 'tasks' && <EmployeeTasksPanel employeeId={employee.id} />}
          {tab === 'profile' && (
            <div className="grid grid-cols-2 gap-4 text-sm">
              {[
                ['UUID', employee.id],
                ['Имя', employee.firstName + ' ' + employee.lastName],
                ['Email', employee.email],
                ['Роль', ROLE_LABELS[employee.role]],
                ['Телефон', employee.phone ?? '—'],
                ['Дата приёма', employee.hiredAt ? formatDate(employee.hiredAt) : '—'],
                ['Статус', employee.isActive ? 'Активен' : 'Неактивен'],
                ['Добавлен', formatDate(employee.createdAt)],
              ].map(([label, value]) => (
                <div key={label}>
                  <p className="text-neutral-400 mb-0.5">{label}</p>
                  <p className="font-medium text-neutral-900 dark:text-neutral-100 break-all">{value}</p>
                </div>
              ))}
              {employee.notes && (
                <div className="col-span-2">
                  <p className="text-neutral-400 mb-0.5">Заметки</p>
                  <p className="font-medium text-neutral-900 dark:text-neutral-100">{employee.notes}</p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function EmployeesPage() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const queryClient = useQueryClient()
  const warehouseId = useAuthStore((s) => s.selectedWarehouseId)
  const ownId = useAuthStore((s) => s.user?.sub)
  const warehouses = useWarehouses().data
  const usersQuery = useUsers()
  const tenantUsers = usersQuery.data
  const tasksQuery = useTasks()
  const tasks = tasksQuery.data
  const employees: EmployeeProfile[] = (tenantUsers ?? []).flatMap((user) => {
    if (!user.email) return []
    return [{
      id: user.id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      role: roleFromServer(tenantUsers, user.id, Role.WORKER),
      isActive: user.isActive,
      createdAt: user.createdAt,
    }]
  })

  const [search, setSearch] = useState('')
  const [showAdd, setShowAdd] = useState(false)
  const [editEmployee, setEditEmployee] = useState<EmployeeProfile | null>(null)
  const [detailEmployee, setDetailEmployee] = useState<EmployeeProfile | null>(null)
  const [assignEmployee, setAssignEmployee] = useState<EmployeeProfile | null>(null)
  const [assignOpen, setAssignOpen] = useState(false)
  const [deleteConfirm, setDeleteConfirm] = useState<EmployeeProfile | null>(null)

  const [accessFor, setAccessFor] = useState<TenantUser | null>(null)
  const saveAccess = useMutation({
    mutationFn: ({ id, warehouseIds }: { id: string; warehouseIds: string[] | null }) =>
      employeesApi.setWarehouseAccess(id, warehouseIds),
    onSuccess: () => {
      toast.success('Доступ к складам изменён')
      setAccessFor(null)
      return queryClient.invalidateQueries({ queryKey: userKeys.all })
    },
    onError: (err) => {
      const status = isAxiosError(err) ? err.response?.status : undefined
      toast.error(
        status === 409
          ? 'Сначала закройте задачи и смены сотрудника на закрываемых складах. Хотя бы у одного администратора должны остаться все склады'
          : status === 403
            ? 'Нет прав: нельзя менять свой доступ и выдавать шире своего'
            : 'Не удалось изменить доступ',
      )
    },
  })

  const accessLabel = (ids: string[] | null) => {
    if (!ids) return 'Все склады'
    if (ids.length === 1) return warehouses?.find((w) => w.id === ids[0])?.name ?? 'Складов: 1'
    return `Складов: ${ids.length}`
  }

  // URL-driven filters
  const roleFilter = searchParams.get('role') as Role | null
  const statusFilter = searchParams.get('status') as 'active' | 'inactive' | null

  const setParam = useCallback((key: string, value: string | null) => {
    const params = new URLSearchParams(searchParams.toString())
    if (value) params.set(key, value)
    else params.delete(key)
    router.replace(`/employees?${params.toString()}`, { scroll: false })
  }, [router, searchParams])

  const clearFilters = () => router.replace('/employees', { scroll: false })
  const hasFilters = roleFilter || statusFilter

  // Workload: active task count per employee
  const workloadMap = useMemo(() => {
    const map: Record<string, number> = {}
    for (const t of tasks ?? []) {
      if (t.assignedTo && (t.status === TaskStatus.ASSIGNED || t.status === TaskStatus.IN_PROGRESS)) {
        map[t.assignedTo] = (map[t.assignedTo] ?? 0) + 1
      }
    }
    return map
  }, [tasks])

  const filtered = employees.filter((e) => {
    const q = search.toLowerCase()
    const matchQ =
      !q ||
      e.firstName.toLowerCase().includes(q) ||
      e.lastName.toLowerCase().includes(q) ||
      e.email.toLowerCase().includes(q) ||
      e.id.toLowerCase().includes(q)
    const matchRole = !roleFilter || e.role === roleFilter
    const matchStatus =
      !statusFilter ||
      (statusFilter === 'active' ? e.isActive : !e.isActive)
    return matchQ && matchRole && matchStatus
  })

  const handleAdd = async (data: EmployeeForm) => {
    if (!warehouseId) {
      toast.error('Выберите склад')
      return
    }
    if (!data.password || data.password.length < 8) {
      toast.error('Пароль не короче 8 символов')
      return
    }
    await employeesApi.create({
      email: data.email,
      password: data.password,
      firstName: data.firstName,
      lastName: data.lastName,
      role: data.role,
      warehouseId,
    })
    await queryClient.invalidateQueries({ queryKey: userKeys.all })
    setShowAdd(false)
  }

  const handleEdit = async (data: EmployeeForm) => {
    if (!editEmployee) return
    await employeesApi.updateProfile(editEmployee.id, { firstName: data.firstName, lastName: data.lastName })
    const serverRole = roleFromServer(tenantUsers, editEmployee.id, data.role)
    if (data.role !== serverRole) await employeesApi.changeRole(editEmployee.id, data.role)
    if (data.isActive === false && editEmployee.isActive) await employeesApi.deactivate(editEmployee.id)
    await queryClient.invalidateQueries({ queryKey: userKeys.all })
    setEditEmployee(null)
    if (detailEmployee?.id === editEmployee.id) {
      setDetailEmployee({ ...detailEmployee, ...data, role: serverRole })
    }
  }

  const handleDelete = async () => {
    if (!deleteConfirm) return
    await employeesApi.deactivate(deleteConfirm.id)
    await queryClient.invalidateQueries({ queryKey: userKeys.all })
    setDeleteConfirm(null)
    if (detailEmployee?.id === deleteConfirm.id) setDetailEmployee(null)
  }

  const activeCount = employees.filter((e) => e.isActive).length

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100 flex items-center gap-2">
            <Users className="h-6 w-6 text-primary-500" />
            Сотрудники
          </h1>
          <p className="text-sm text-neutral-500 mt-0.5">
            {tenantUsers && `${filtered.length} из ${employees.length} сотрудников`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => router.push('/employees/workload')}>
            <Clock className="h-4 w-4" /> Загрузка сейчас
          </Button>
          <Button variant="secondary" onClick={() => setAssignOpen(true)}>
            <Zap className="h-4 w-4" /> Назначить задачу
          </Button>
          <Button onClick={() => setShowAdd(true)}>
            <Plus className="h-4 w-4" /> Добавить сотрудника
          </Button>
        </div>
      </div>

      {/* Summary KPIs */}
      {!usersQuery.isLoadingError && <div className="grid grid-cols-3 gap-4">
        <KpiCard
          title="Всего сотрудников"
          value={employees.length}
          icon={<Users className="h-5 w-5 text-primary-500" />}
        />
        <KpiCard
          title="Активных"
          value={activeCount}
          icon={<CheckCircle className="h-5 w-5 text-success-500" />}
          accent="success"
        />
        <KpiCard
          title="Неактивных"
          value={employees.length - activeCount}
          icon={<XCircle className="h-5 w-5 text-neutral-400" />}
          accent={employees.length - activeCount > 0 ? 'warning' : 'none'}
        />
      </div>}

      {/* Filters */}
      <div className="flex items-end gap-3 flex-wrap">
        <div className="flex-1 min-w-48">
          <Input
            label="Поиск"
            placeholder="Имя, email или UUID..."
            leftIcon={<Search className="h-4 w-4" />}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
        <div className="w-44">
          <Select
            label="Роль"
            value={roleFilter ?? ''}
            onChange={(e) => setParam('role', e.target.value || null)}
          >
            <option value="">Все роли</option>
            {Object.values(Role).map((r) => (
              <option key={r} value={r}>{ROLE_LABELS[r]}</option>
            ))}
          </Select>
        </div>
        <div className="w-40">
          <Select
            label="Статус"
            value={statusFilter ?? ''}
            onChange={(e) => setParam('status', e.target.value || null)}
          >
            <option value="">Все</option>
            <option value="active">Активные</option>
            <option value="inactive">Неактивные</option>
          </Select>
        </div>
        {hasFilters && (
          <div className="pb-0.5">
            <Button variant="ghost" size="sm" onClick={clearFilters}>
              <X className="h-3.5 w-3.5" /> Сбросить
            </Button>
          </div>
        )}
      </div>

      {tasksQuery.isLoadingError && !usersQuery.isLoadingError && (
        <QueryError query={tasksQuery} title="Не удалось загрузить нагрузку сотрудников" className="py-4" />
      )}

      {/* Table */}
      {usersQuery.isLoadingError ? (
        <QueryError query={usersQuery} />
      ) : usersQuery.isLoading ? (
        <TableSkeleton rows={8} cols={6} />
      ) : !employees.length ? (
        <EmptyState
          icon={<Users className="h-12 w-12" />}
          title="Нет сотрудников"
          description="Добавьте первого сотрудника, нажав кнопку выше"
          action={
            <Button onClick={() => setShowAdd(true)}>
              <Plus className="h-4 w-4" /> Добавить сотрудника
            </Button>
          }
        />
      ) : !filtered.length ? (
        <EmptyState
          icon={<Search className="h-10 w-10" />}
          title="Ничего не найдено"
          description="Попробуйте изменить фильтры поиска"
        />
      ) : (
        <Table
          columns={[
            {
              key: 'name',
              header: 'Сотрудник',
              render: (e) => (
                <div className="flex items-center gap-3">
                  <div className="h-8 w-8 rounded-full bg-primary-100 dark:bg-primary-900/30 flex items-center justify-center text-primary-600 dark:text-primary-300 font-bold text-xs shrink-0">
                    {e.firstName[0]}{e.lastName[0]}
                  </div>
                  <div>
                    <p className="font-medium text-neutral-900 dark:text-neutral-100">
                      {e.firstName} {e.lastName}
                    </p>
                    <p className="text-xs text-neutral-400">{e.email}</p>
                  </div>
                </div>
              ),
            },
            {
              key: 'role',
              header: 'Роль',
              render: (e) => {
                const role = roleFromServer(tenantUsers, e.id, e.role)
                return (
                  <Badge variant={ROLE_BADGE[role]} dot={false}>
                    {ROLE_LABELS[role]}
                  </Badge>
                )
              },
            },
            {
              key: 'status',
              header: 'Статус',
              render: (e) => (
                <Badge variant={e.isActive ? 'active' : 'cancelled'} dot>
                  {e.isActive ? 'Активен' : 'Неактивен'}
                </Badge>
              ),
            },
            {
              key: 'access',
              header: 'Доступ к складам',
              render: (e) => {
                const user = tenantUsers?.find((u) => u.id === e.id)
                return user && <span className="text-sm">{accessLabel(user.readWarehouseIds)}</span>
              },
            },
            {
              key: 'workload',
              header: 'Нагрузка',
              render: (e) => {
                if (tasksQuery.isLoadingError) return <span className="text-xs text-neutral-500">Не загружено</span>
                const count = workloadMap[e.id] ?? 0
                if (!count) return <span className="text-xs text-neutral-400">—</span>
                return (
                  <span className={[
                    'inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full',
                    count >= 5
                      ? 'bg-danger-50 text-danger-700'
                      : count >= 3
                      ? 'bg-warning-50 text-warning-700'
                      : 'bg-success-50 text-success-700',
                  ].join(' ')}>
                    <ClipboardList className="h-3 w-3" />
                    {count}
                  </span>
                )
              },
            },
            {
              key: 'actions',
              header: '',
              render: (e) => (
                <div className="flex items-center gap-1 justify-end">
                  <Button
                    size="xs"
                    variant="ghost"
                    title="Назначить задачу"
                    onClick={(ev) => { ev.stopPropagation(); setAssignEmployee(e) }}
                  >
                    <Zap className="h-3.5 w-3.5 text-warning-500" />
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label={`Открыть карточку: ${e.firstName} ${e.lastName}`}
                    onClick={(ev) => { ev.stopPropagation(); setDetailEmployee(e) }}
                  >
                    <BarChart2 className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label={`Изменить: ${e.firstName} ${e.lastName}`}
                    onClick={(ev) => { ev.stopPropagation(); setEditEmployee(e) }}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  {e.id !== ownId && (
                    <Button
                      size="xs"
                      variant="ghost"
                      title="Доступ к складам"
                      aria-label={`Доступ к складам: ${e.firstName} ${e.lastName}`}
                      disabled={!warehouses}
                      onClick={(ev) => {
                        ev.stopPropagation()
                        setAccessFor(tenantUsers?.find((u) => u.id === e.id) ?? null)
                      }}
                    >
                      <Warehouse aria-hidden className="h-3.5 w-3.5" />
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="ghost"
                    aria-label={`Удалить: ${e.firstName} ${e.lastName}`}
                    onClick={(ev) => { ev.stopPropagation(); setDeleteConfirm(e) }}
                  >
                    <Trash2 className="h-3.5 w-3.5 text-danger-500" />
                  </Button>
                </div>
              ),
            },
          ]}
          data={filtered}
          keyExtractor={(e) => e.id}
          onRowClick={(e) => setDetailEmployee(e)}
        />
      )}

      {/* Add modal */}
      {showAdd && (
        <EmployeeFormModal onSave={handleAdd} onClose={() => setShowAdd(false)} />
      )}

      {/* Edit modal */}
      {editEmployee && (
        <EmployeeFormModal
          initial={editEmployee}
          onSave={handleEdit}
          onClose={() => setEditEmployee(null)}
        />
      )}

      {/* Detail modal */}
      {detailEmployee && (
        <EmployeeDetail
          employee={detailEmployee}
          onEdit={() => { setEditEmployee(detailEmployee); setDetailEmployee(null) }}
          onAssign={() => { setAssignEmployee(detailEmployee); setDetailEmployee(null) }}
          onClose={() => setDetailEmployee(null)}
        />
      )}

      {/* Quick assign modal */}
      {assignEmployee && (
        <QuickAssignModal
          employee={assignEmployee}
          onClose={() => setAssignEmployee(null)}
        />
      )}

      {assignOpen && (
        <AssignTaskModal onClose={() => setAssignOpen(false)} />
      )}

      {accessFor && warehouses && (
        <WarehouseAccessForm
          name={`${accessFor.firstName} ${accessFor.lastName}`}
          current={accessFor.readWarehouseIds}
          warehouses={warehouses}
          busy={saveAccess.isPending}
          onSave={(warehouseIds) => saveAccess.mutate({ id: accessFor.id, warehouseIds })}
          onClose={() => setAccessFor(null)}
        />
      )}

      {/* Delete confirm */}
      {deleteConfirm && (
        <Modal open onClose={() => setDeleteConfirm(null)} title="Удалить сотрудника?" size="sm">
          <div className="p-6 space-y-4">
            <p className="text-neutral-700 dark:text-neutral-300">
              Удалить{' '}
              <span className="font-semibold">
                {deleteConfirm.firstName} {deleteConfirm.lastName}
              </span>{' '}
              из реестра? Это действие нельзя отменить.
            </p>
            <div className="flex justify-end gap-3">
              <Button variant="secondary" onClick={() => setDeleteConfirm(null)}>Отмена</Button>
              <Button variant="danger" onClick={handleDelete}>Удалить</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
