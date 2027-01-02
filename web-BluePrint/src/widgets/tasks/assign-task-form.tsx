'use client'

import { useState } from 'react'
import { isAxiosError } from 'axios'
import { UserCheck } from 'lucide-react'
import type { Task } from '@/entities/task/types'
import { useWorkload } from '@/features/employees/api/use-workload'
import { useAssignTask } from '@/features/tasks/api/use-tasks'
import { useUsers } from '@/features/users/api/use-users'
import { Button } from '@/shared/ui/button'
import { QueryError } from '@/shared/ui/query-error'
import { Select } from '@/shared/ui/select'
import { StaffOptions } from '@/widgets/employees/staff-options'

/** The server accepts only active people attached to the task's warehouse, so only they are listed. */
export function AssignTaskForm({ task, onClose }: { task: Task; onClose: () => void }) {
  const [userId, setUserId] = useState('')
  const assign = useAssignTask()
  const workload = useWorkload(task.warehouseId, 15)
  const users = useUsers()
  // A plan without the workforce module refuses the warehouse list; then offer all active people.
  const refused = isAxiosError(workload.error) && workload.error.response?.status === 403
  const query = refused ? users : workload
  const staff = refused
    ? users.data?.filter((u) => u.isActive).map((u) => ({ userId: u.id, name: `${u.firstName} ${u.lastName}` }))
    : workload.data?.staff

  if (query.isLoadingError) return <QueryError query={query} title="Не удалось загрузить сотрудников" />
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        assign.mutate({ taskId: task.id, userId }, { onSuccess: onClose })
      }}
      className="p-6 space-y-4"
    >
      <Select
        label="Сотрудник"
        required
        value={userId}
        onChange={(e) => setUserId(e.target.value)}
        disabled={!staff?.length}
        helperText={
          staff && !staff.length
            ? 'К складу никто не привязан. Привяжите людей: Сотрудники → Загрузка сейчас → Сотрудники склада'
            : undefined
        }
      >
        <option value="">{staff ? 'Выберите сотрудника' : 'Загрузка…'}</option>
        <StaffOptions staff={staff} type={task.type} />
      </Select>
      <div className="flex justify-end gap-3 pt-2">
        <Button variant="secondary" type="button" onClick={onClose}>
          Отмена
        </Button>
        <Button write type="submit" disabled={!userId} loading={assign.isPending}>
          <UserCheck className="h-4 w-4" />
          Назначить
        </Button>
      </div>
    </form>
  )
}
