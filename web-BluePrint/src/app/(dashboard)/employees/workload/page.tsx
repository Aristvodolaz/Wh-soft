'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { CalendarPlus, LineChart, Shuffle, Users } from 'lucide-react'
import { Role } from '@/entities/auth/types'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { useAddShift, useCancelShift, useWarehouseStaff, useWorkload } from '@/features/employees/api/use-workload'
import { useUsers } from '@/features/users/api/use-users'
import { useWarehouses } from '@/features/warehouses/api/use-warehouses'
import { useHasRole } from '@/shared/hooks/use-permissions'
import { Button } from '@/shared/ui/button'
import { EmptyState } from '@/shared/ui/empty-state'
import { ErrorState } from '@/shared/ui/error-state'
import { QueryError } from '@/shared/ui/query-error'
import { Modal } from '@/shared/ui/modal'
import { Select } from '@/shared/ui/select'
import { Skeleton } from '@/shared/ui/skeleton'
import { DistributionModal } from '@/widgets/employees/distribution-modal'
import { ShiftForm } from '@/widgets/employees/shift-form'
import { ShiftList } from '@/widgets/employees/shift-list'
import { StaffForm } from '@/widgets/employees/staff-form'
import { WorkloadPanel } from '@/widgets/employees/workload-panel'

const IDLE_LIMITS = [5, 10, 15, 30, 60]

export default function WorkloadPage() {
  const { selectedWarehouseId, setWarehouse } = useAuthStore()
  const warehouses = useWarehouses()
  const list = warehouses.data
  useEffect(() => {
    if (!selectedWarehouseId && list?.length) setWarehouse(list[0].id)
  }, [list, selectedWarehouseId, setWarehouse])

  const warehouseId = selectedWarehouseId ?? ''
  const [idleMinutes, setIdleMinutes] = useState(15)
  const [open, setOpen] = useState<'shift' | 'staff' | 'distribution' | null>(null)
  const live = useWorkload(warehouseId, idleMinutes)
  const addShift = useAddShift(warehouseId)
  const cancelShift = useCancelShift(warehouseId)
  const changeStaff = useWarehouseStaff(warehouseId)
  const users = useUsers()
  const canEdit = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  // A failed background refresh must not leave old numbers looking live.
  const failed = warehouses.isError ? warehouses : live.isError ? live : null

  return (
    <section aria-label="Загрузка сотрудников" className="space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-2xl font-bold text-[color:var(--ds-color-text-primary)]">Загрузка сотрудников</h1>
        {list && list.length > 0 && (
          <div className="flex flex-wrap items-end gap-3">
            <Select label="Склад" value={warehouseId} onChange={(e) => setWarehouse(e.target.value)}>
              {list.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
            <Select label="Предупреждать без задачи" value={idleMinutes} onChange={(e) => setIdleMinutes(Number(e.target.value))}>
              {IDLE_LIMITS.map((m) => <option key={m} value={m}>{`через ${m} мин`}</option>)}
            </Select>
            <Link
              href="/employees/forecast"
              className="inline-flex h-9 items-center gap-2 rounded-[var(--ds-radius-control)] px-3 text-sm font-medium text-[color:var(--ds-color-text-secondary)] hover:bg-[var(--ds-color-interactive-hover)]"
            >
              <LineChart aria-hidden className="h-4 w-4" /> Прогноз на неделю
            </Link>
            {canEdit && live.data && (
              <>
                <Button write variant="secondary" onClick={() => setOpen('distribution')} disabled={!live.data.unassignedTasks}>
                  <Shuffle aria-hidden className="h-4 w-4" /> Распределить задания
                </Button>
                <Button write variant="secondary" onClick={() => setOpen('staff')}>
                  <Users aria-hidden className="h-4 w-4" /> Сотрудники склада
                </Button>
                <Button write onClick={() => setOpen('shift')}>
                  <CalendarPlus aria-hidden className="h-4 w-4" /> Назначить смену
                </Button>
              </>
            )}
          </div>
        )}
      </div>
      {failed ? (
        <ErrorState action={<Button variant="secondary" onClick={() => failed.refetch()}>Повторить</Button>} />
      ) : list?.length === 0 ? (
        <EmptyState title="Складов пока нет" />
      ) : live.data ? (
        <>
          <WorkloadPanel live={live.data} />
          <ShiftList
            shifts={live.data.shifts}
            staff={live.data.staff}
            canEdit={canEdit}
            busy={cancelShift.isPending}
            onCancel={cancelShift.mutateAsync}
          />
        </>
      ) : (
        <Skeleton className="h-64 w-full" />
      )}
      {open === 'staff' && users.isLoadingError && (
        <Modal open onClose={() => setOpen(null)} title="Сотрудники склада" size="sm">
          <QueryError query={users} />
        </Modal>
      )}
      {open === 'distribution' && (
        <DistributionModal warehouseId={warehouseId} onClose={() => setOpen(null)} />
      )}
      {open === 'shift' && live.data && (
        <ShiftForm
          staff={live.data.staff}
          busy={addShift.isPending}
          onSave={addShift.mutateAsync}
          onClose={() => setOpen(null)}
        />
      )}
      {open === 'staff' && live.data && !users.isLoadingError && (
        <StaffForm
          staff={live.data.staff}
          users={users.data ?? []}
          busy={changeStaff.isPending}
          onChange={(userId, attach) => changeStaff.mutate({ userId, attach })}
          onClose={() => setOpen(null)}
        />
      )}
    </section>
  )
}
