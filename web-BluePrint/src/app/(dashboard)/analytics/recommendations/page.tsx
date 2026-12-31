'use client'

import { useEffect } from 'react'
import { Role } from '@/entities/auth/types'
import { useAuthStore } from '@/features/auth/store/auth-store'
import {
  useClearDemand, useCreateReplenishment, useDemandHistory, useForecastAccuracy, useImportDemand,
  useReplenishmentForecast, useReplenishmentSettings, useSaveReplenishmentSettings,
} from '@/features/optimization/api/use-demand'
import {
  useApplySlotting, useSaveSlottingSettings, useSlottingEffect, useSlottingPlan, useSlottingSettings,
} from '@/features/optimization/api/use-slotting'
import { useWarehouses } from '@/features/warehouses/api/use-warehouses'
import { useHasRole } from '@/shared/hooks/use-permissions'
import { Button } from '@/shared/ui/button'
import { EmptyState } from '@/shared/ui/empty-state'
import { ErrorState } from '@/shared/ui/error-state'
import { QueryError } from '@/shared/ui/query-error'
import { Select } from '@/shared/ui/select'
import { Skeleton } from '@/shared/ui/skeleton'
import { ClassMatrix } from '@/widgets/optimization/class-matrix'
import { DemandHistory } from '@/widgets/optimization/demand-history'
import { ForecastAccuracy } from '@/widgets/optimization/forecast-accuracy'
import { PlanReview } from '@/widgets/optimization/plan-review'
import { ReplenishmentSettings } from '@/widgets/optimization/replenishment-settings'
import { SlottingEffect } from '@/widgets/optimization/slotting-effect'
import { SlottingSettings } from '@/widgets/optimization/slotting-settings'
import { StockForecast } from '@/widgets/optimization/stock-forecast'

export default function RecommendationsPage() {
  const { selectedWarehouseId, setWarehouse } = useAuthStore()
  const warehouses = useWarehouses()
  const list = warehouses.data
  useEffect(() => {
    if (!selectedWarehouseId && list?.length) setWarehouse(list[0].id)
  }, [list, selectedWarehouseId, setWarehouse])

  const warehouseId = selectedWarehouseId ?? ''
  const plan = useSlottingPlan(warehouseId)
  const apply = useApplySlotting(warehouseId)
  const rules = useSlottingSettings(warehouseId)
  const saveRules = useSaveSlottingSettings(warehouseId)
  const effect = useSlottingEffect(warehouseId)
  const history = useDemandHistory(warehouseId)
  const forecast = useReplenishmentForecast(warehouseId)
  const importDemand = useImportDemand(warehouseId)
  const clearDemand = useClearDemand(warehouseId)
  const replenish = useCreateReplenishment(warehouseId)
  const settings = useReplenishmentSettings(warehouseId)
  const saveSettings = useSaveReplenishmentSettings(warehouseId)
  const accuracy = useForecastAccuracy(warehouseId)
  const canApply = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  const failed = warehouses.isError ? warehouses : plan.isError ? plan : null

  return (
    <section aria-label="Рекомендации" className="space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-2xl font-bold text-[color:var(--ds-color-text-primary)]">Рекомендации размещения</h1>
        {list && list.length > 0 && (
          <Select label="Склад" value={warehouseId} onChange={(e) => setWarehouse(e.target.value)}>
            {list.map((w) => (
              <option key={w.id} value={w.id}>{w.name}</option>
            ))}
          </Select>
        )}
      </div>
      {failed ? (
        <ErrorState action={<Button variant="secondary" onClick={() => failed.refetch()}>Повторить</Button>} />
      ) : list?.length === 0 ? (
        <EmptyState title="Складов пока нет" />
      ) : plan.data ? (
        <PlanReview plan={plan.data} canApply={canApply} applying={apply.isPending} onApply={apply.mutateAsync} />
      ) : (
        <Skeleton className="h-64 w-full" />
      )}
      {plan.data && plan.data.classified.length > 0 && <ClassMatrix key={`classes-${warehouseId}`} items={plan.data.classified} />}
      {rules.isLoadingError && <QueryError query={rules} title="Не удалось загрузить правила размещения" />}
      {rules.data && (
        <SlottingSettings
          settings={rules.data}
          canEdit={canApply}
          saving={saveRules.isPending}
          onSave={saveRules.mutateAsync}
        />
      )}
      {effect.isLoadingError && <QueryError query={effect} title="Не удалось сравнить прогноз и факт" />}
      {effect.data && <SlottingEffect effect={effect.data} />}
      {history.isLoadingError && <QueryError query={history} title="Не удалось загрузить историю спроса" />}
      {history.data && (
        <DemandHistory
          key={warehouseId}
          summary={history.data}
          canEdit={canApply}
          busy={importDemand.isPending || clearDemand.isPending}
          onImport={(file, dryRun) => importDemand.mutateAsync({ file, dryRun })}
          onClear={() => clearDemand.mutateAsync()}
        />
      )}
      {settings.isLoadingError && <QueryError query={settings} title="Не удалось загрузить настройку пополнения" />}
      {settings.data && (
        <ReplenishmentSettings
          settings={settings.data}
          canEdit={canApply}
          saving={saveSettings.isPending}
          onSave={saveSettings.mutateAsync}
        />
      )}
      {forecast.data ? (
        <StockForecast
          items={forecast.data}
          canCreate={canApply}
          creating={replenish.isPending}
          onCreate={() => replenish.mutate()}
        >
          <ForecastAccuracy
            report={accuracy.data}
            checking={accuracy.isFetching}
            failed={accuracy.isError}
            onCheck={() => accuracy.refetch()}
          />
        </StockForecast>
      ) : (
        forecast.isError && (
          <ErrorState
            title="Не удалось построить прогноз остатков"
            action={<Button variant="secondary" onClick={() => forecast.refetch()}>Повторить</Button>}
          />
        )
      )}
    </section>
  )
}
