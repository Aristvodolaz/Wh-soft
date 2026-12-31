'use client'

import { useEffect } from 'react'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { useWarehouses } from '@/features/warehouses/api/use-warehouses'
import { useOrdersAnalytics, useInventoryAnalytics, useTasksAnalytics, useUtilization, usePerformance } from '@/features/analytics/api/use-analytics'
import { Card, CardHeader, CardContent } from '@/shared/ui/card'
import { KpiCard } from '@/shared/ui/kpi-card'
import { Select } from '@/shared/ui/select'
import { QueryError } from '@/shared/ui/query-error'
import { Skeleton } from '@/shared/ui/skeleton'
import {
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer,
  PieChart, Pie, Cell, Legend,
  RadarChart, Radar, PolarGrid, PolarAngleAxis, PolarRadiusAxis,
  FunnelChart, Funnel,
} from 'recharts'
import { formatPercent } from '@/shared/lib/format'
import { TrendingUp, AlertTriangle, } from 'lucide-react'
import { Button } from '@/shared/ui/button'
import { useReplenishmentForecast } from '@/features/optimization/api/use-demand'
import { useSlottingPlan } from '@/features/optimization/api/use-slotting'
import { AbcClasses, PerformancePanels } from '@/widgets/dashboard/performance-panels'

const TASK_COLORS = ['#3B82F6', '#22C55E', '#F59E0B', '#EF4444', '#94A3B8', '#06B6D4']

export default function AnalyticsPage() {
  const warehousesQuery = useWarehouses()
  const warehouses = warehousesQuery.data
  const { selectedWarehouseId, setWarehouse } = useAuthStore()

  useEffect(() => {
    if (!selectedWarehouseId && warehouses?.length) {
      setWarehouse(warehouses[0].id)
    }
  }, [warehouses, selectedWarehouseId, setWarehouse])

  const warehouseId = selectedWarehouseId ?? ''
  const ordersQuery = useOrdersAnalytics(warehouseId)
  const { data: orders, isLoading: ordersLoading } = ordersQuery
  const inventoryQuery = useInventoryAnalytics(warehouseId)
  const { data: inventory, isLoading: invLoading } = inventoryQuery
  const tasksQuery = useTasksAnalytics(warehouseId)
  const { data: tasks, isLoading: tasksLoading } = tasksQuery
  const utilQuery = useUtilization(warehouseId)
  const { data: util, isLoading: utilLoading } = utilQuery
  const kpiFailed = [inventoryQuery, utilQuery].find((q) => q.isLoadingError)
  const performance = usePerformance(warehouseId)
  const forecast = useReplenishmentForecast(warehouseId)
  const slotting = useSlottingPlan(warehouseId)

  const orderStatusData = orders
    ? [
        { name: 'Черновик', value: orders.draft },
        { name: 'Подтверждён', value: orders.confirmed },
        { name: 'В сборке', value: orders.inPicking },
        { name: 'Собран', value: orders.picked },
        { name: 'В упаковке', value: orders.inPacking },
        { name: 'Отгружен', value: orders.shipped },
        { name: 'Доставлен или завершён', value: orders.delivered },
        { name: 'Отменён', value: orders.cancelled },
      ].filter((d) => d.value > 0)
    : []

  const taskStatusData = tasks
    ? [
        { name: 'Ожидает', value: tasks.pending },
        { name: 'Назначена', value: tasks.assigned },
        { name: 'В работе', value: tasks.inProgress },
        { name: 'Выполнена', value: tasks.completed },
        { name: 'Провалена', value: tasks.failed },
        { name: 'Отменена', value: tasks.cancelled },
      ].filter((d) => d.value > 0)
    : []

  const funnelData = orders
    ? [
        { name: 'Создано', value: orders.total, fill: '#60A5FA' },
        { name: 'Подтверждено', value: orders.confirmed + orders.inPicking + orders.picked + orders.inPacking + orders.packed + orders.shipped + orders.delivered, fill: '#3B82F6' },
        { name: 'В обработке', value: orders.inPicking + orders.picked + orders.inPacking + orders.packed, fill: '#2563EB' },
        { name: 'Доставлено или завершено', value: orders.delivered, fill: '#1D4ED8' },
      ].filter((d) => d.value > 0)
    : []

  const radarData = tasks
    ? [
        { metric: 'Выполнение', value: tasks.todayTotal > 0 ? Math.round((tasks.completed / tasks.todayTotal) * 100) : 0 },
        { metric: 'Активность', value: tasks.todayTotal > 0 ? Math.round(((tasks.assigned + tasks.inProgress) / tasks.todayTotal) * 100) : 0 },
        { metric: 'Надёжность', value: tasks.todayTotal > 0 ? Math.round(((tasks.todayTotal - tasks.failed) / tasks.todayTotal) * 100) : 0 },
        { metric: 'Загрузка', value: tasks.todayTotal > 0 ? Math.min(100, Math.round((tasks.inProgress / Math.max(tasks.todayTotal, 1)) * 200)) : 0 },
      ]
    : []

  if (warehousesQuery.isLoadingError) {
    return (
      <div className="p-6 space-y-6">
        <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">Аналитика</h1>
        <QueryError query={warehousesQuery} title="Не удалось загрузить склады" />
      </div>
    )
  }

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">Аналитика</h1>
        <div className="flex items-center gap-2">
          {warehouses && warehouses.length > 0 && (
            <Select
              value={selectedWarehouseId ?? ''}
              onChange={(e) => setWarehouse(e.target.value)}
              className="w-52"
            >
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </Select>
          )}
        </div>
      </div>

      {/* KPI row */}
      {kpiFailed ? <QueryError query={kpiFailed} /> : <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard title="Всего SKU" value={inventory?.totalSkus ?? 0} loading={invLoading}
          icon={<TrendingUp className="h-5 w-5" />} />
        <KpiCard title="Единиц на складе" value={inventory?.totalUnits ?? 0} loading={invLoading} />
        <KpiCard title="Доступно" value={inventory?.availableUnits ?? 0} loading={invLoading} />
        <KpiCard title="В резерве" value={inventory?.reservedUnits ?? 0} loading={invLoading} />
        <KpiCard title="Просрочено" value={inventory?.expiredUnits ?? 0}
          accent={inventory?.expiredUnits ? 'danger' : 'none'} loading={invLoading} />
        <KpiCard title="Низкий остаток" value={inventory?.lowStockCount ?? 0}
          accent={inventory?.lowStockCount ? 'warning' : 'none'} loading={invLoading}
          icon={inventory?.lowStockCount ? <AlertTriangle className="h-5 w-5 text-warning-500" /> : undefined} />
        <KpiCard title="Заполненность" value={util ? formatPercent(util.utilizationPct) : '—'}
          accent={util && util.utilizationPct > 85 ? 'danger' : util && util.utilizationPct > 70 ? 'warning' : 'none'}
          loading={utilLoading} />
      </div>}

      <PerformancePanels
        data={performance.data}
        failed={performance.isError}
        onRetry={() => performance.refetch()}
        forecast={forecast.isError ? null : forecast.data}
        plan={slotting.isError ? null : slotting.data}
      />

      {/* Charts row */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">Заказы по статусам</h3>
          </CardHeader>
          <CardContent>
            {ordersLoading ? (
              <Skeleton className="h-56 w-full rounded" />
            ) : ordersQuery.isLoadingError ? (
              <QueryError query={ordersQuery} />
            ) : (
              <ResponsiveContainer width="100%" height={224}>
                <BarChart data={orderStatusData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} angle={-30} textAnchor="end" height={50} />
                  <YAxis tick={{ fontSize: 12 }} />
                  <Tooltip />
                  <Bar dataKey="value" fill="#3B82F6" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">Задачи сегодня</h3>
          </CardHeader>
          <CardContent>
            {tasksLoading ? (
              <Skeleton className="h-56 w-full rounded" />
            ) : tasksQuery.isLoadingError ? (
              <QueryError query={tasksQuery} />
            ) : (
              <ResponsiveContainer width="100%" height={224}>
                <PieChart>
                  <Pie
                    data={taskStatusData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    outerRadius="90%"
                  >
                    {taskStatusData.map((_, i) => (
                      <Cell key={i} fill={TASK_COLORS[i % TASK_COLORS.length]} />
                    ))}
                  </Pie>
                  <Tooltip />
                  {/* Labels beside the slices leave the card on a phone; the list below them wraps. */}
                  <Legend formatter={(name, entry) => `${name}: ${entry.payload?.value ?? 0}`} />
                </PieChart>
              </ResponsiveContainer>
            )}
          </CardContent>
        </Card>
      </div>

      {/* Funnel + Radar */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader><h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">Воронка заказов</h3></CardHeader>
          <CardContent>
            {ordersLoading ? <Skeleton className="h-48 w-full rounded" /> : ordersQuery.isLoadingError ? <QueryError query={ordersQuery} /> : funnelData.length > 0 ? (
              <>
                <ResponsiveContainer width="100%" height={192}>
                  <FunnelChart>
                    <Tooltip />
                    <Funnel dataKey="value" data={funnelData} isAnimationActive />
                  </FunnelChart>
                </ResponsiveContainer>
                <ul className="mt-3 space-y-1 text-sm text-neutral-600 dark:text-neutral-300">
                  {funnelData.map((step) => (
                    <li key={step.name} className="flex items-center gap-2">
                      <span aria-hidden className="h-3 w-3 shrink-0 rounded-sm" style={{ backgroundColor: step.fill }} />
                      {step.name}: {step.value}
                    </li>
                  ))}
                </ul>
              </>
            ) : <p className="text-sm text-neutral-400 text-center py-12">Нет данных</p>}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">Эффективность задач</h3></CardHeader>
          <CardContent>
            {tasksLoading ? <Skeleton className="h-48 w-full rounded" /> : tasksQuery.isLoadingError ? <QueryError query={tasksQuery} /> : radarData.length > 0 ? (
              <ResponsiveContainer width="100%" height={192}>
                <RadarChart data={radarData}>
                  <PolarGrid />
                  <PolarAngleAxis dataKey="metric" tick={{ fontSize: 11 }} />
                  <PolarRadiusAxis angle={30} domain={[0, 100]} tick={{ fontSize: 10 }} />
                  <Radar dataKey="value" stroke="#3B82F6" fill="#3B82F6" fillOpacity={0.3} />
                  <Tooltip />
                </RadarChart>
              </ResponsiveContainer>
            ) : <p className="text-sm text-neutral-400 text-center py-12">Нет данных</p>}
          </CardContent>
        </Card>
      </div>

      {/* Utilization */}
      {util && (
        <Card>
          <CardHeader>
            <h3 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">Использование ячеек</h3>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 sm:gap-8">
              <div>
                <p className="text-xs text-neutral-400 mb-1">Всего ячеек</p>
                <p className="text-3xl font-bold text-neutral-900 dark:text-neutral-100">{util.totalCells}</p>
              </div>
              <div>
                <p className="text-xs text-neutral-400 mb-1">Занято</p>
                <p className="text-3xl font-bold text-warning-600">{util.occupiedCells}</p>
              </div>
              <div>
                <p className="text-xs text-neutral-400 mb-1">Заполненность</p>
                <p className="text-3xl font-bold text-neutral-900 dark:text-neutral-100">{formatPercent(util.utilizationPct)}</p>
                <div className="mt-2 h-2 bg-neutral-100 dark:bg-neutral-700 rounded-full overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${util.utilizationPct}%`,
                      backgroundColor: util.utilizationPct > 85 ? '#EF4444' : util.utilizationPct > 70 ? '#F59E0B' : '#22C55E',
                    }}
                  />
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <AbcClasses plan={slotting.data} failed={slotting.isError} />
    </div>
  )
}
