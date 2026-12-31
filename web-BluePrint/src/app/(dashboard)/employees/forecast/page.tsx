'use client'

import { useEffect } from 'react'
import Link from 'next/link'
import { Activity } from 'lucide-react'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { useWorkloadForecast } from '@/features/employees/api/use-workload'
import { useWarehouses } from '@/features/warehouses/api/use-warehouses'
import { EmptyState } from '@/shared/ui/empty-state'
import { QueryError } from '@/shared/ui/query-error'
import { Select } from '@/shared/ui/select'
import { Skeleton } from '@/shared/ui/skeleton'
import { ForecastPanel } from '@/widgets/employees/forecast-panel'

export default function WorkforceForecastPage() {
  const { selectedWarehouseId, setWarehouse } = useAuthStore()
  const warehouses = useWarehouses()
  const list = warehouses.data
  useEffect(() => {
    if (!selectedWarehouseId && list?.length) setWarehouse(list[0].id)
  }, [list, selectedWarehouseId, setWarehouse])
  const warehouseId = selectedWarehouseId ?? ''
  const forecast = useWorkloadForecast(warehouseId)
  const failed = warehouses.isError ? warehouses : forecast.isError ? forecast : null

  return (
    <section aria-label="Прогноз персонала" className="space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-2xl font-bold text-[color:var(--ds-color-text-primary)]">Сколько людей нужно</h1>
        {list && list.length > 0 && (
          <div className="flex flex-wrap items-end gap-3">
            <Select label="Склад" value={warehouseId} onChange={(e) => setWarehouse(e.target.value)}>
              {list.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
            <Link
              href="/employees/workload"
              className="inline-flex h-9 items-center gap-2 rounded-[var(--ds-radius-control)] px-3 text-sm font-medium text-[color:var(--ds-color-text-secondary)] hover:bg-[var(--ds-color-interactive-hover)]"
            >
              <Activity aria-hidden className="h-4 w-4" /> Загрузка сейчас и смены
            </Link>
          </div>
        )}
      </div>
      {failed ? (
        <QueryError query={failed} />
      ) : list?.length === 0 ? (
        <EmptyState title="Складов пока нет" />
      ) : forecast.data ? (
        <ForecastPanel key={warehouseId} forecast={forecast.data} />
      ) : (
        <Skeleton className="h-64 w-full" />
      )}
    </section>
  )
}
