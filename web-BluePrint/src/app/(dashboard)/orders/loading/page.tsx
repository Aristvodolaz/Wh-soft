'use client'

import { useEffect, useState } from 'react'
import { Calculator, Pencil, Plus, Trash2 } from 'lucide-react'
import { Role } from '@/entities/auth/types'
import { ORDER_STATUS_LABELS, type Order } from '@/entities/order/types'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { useWorkload } from '@/features/employees/api/use-workload'
import {
  unmeasuredProducts, useArchiveVehicle, useLoadableOrders, useLoadingTask, useSaveMeasures, useSaveVehicle, useVehicles,
  type LoadingRequest, type LoadingResult as Result, type UnmeasuredProduct,
} from '@/features/optimization/api/use-loading'
import { useWarehouses } from '@/features/warehouses/api/use-warehouses'
import { useHasRole } from '@/shared/hooks/use-permissions'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { ErrorState } from '@/shared/ui/error-state'
import { QueryError } from '@/shared/ui/query-error'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'
import { Select } from '@/shared/ui/select'
import { Skeleton } from '@/shared/ui/skeleton'
import { Table } from '@/shared/ui/table'
import { LoadingResult } from '@/widgets/loading/loading-result'
import { MeasureForm } from '@/widgets/loading/measure-form'
import { VehicleForm } from '@/widgets/loading/vehicle-form'

export default function LoadingPage() {
  const { selectedWarehouseId, setWarehouse } = useAuthStore()
  const warehouses = useWarehouses()
  const list = warehouses.data
  useEffect(() => {
    if (!selectedWarehouseId && list?.length) setWarehouse(list[0].id)
  }, [list, selectedWarehouseId, setWarehouse])
  const warehouseId = selectedWarehouseId ?? ''

  const canEdit = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  const vehicles = useVehicles()
  const orders = useLoadableOrders(warehouseId)
  const workload = useWorkload(warehouseId, 15)
  const staff = workload.data?.staff ?? []
  const saveVehicle = useSaveVehicle()
  const archiveVehicle = useArchiveVehicle()
  const saveMeasures = useSaveMeasures()
  const calculate = useLoadingTask(warehouseId)

  const [pickedVehicle, setPickedVehicle] = useState('')
  const [stops, setStops] = useState<Record<string, string>>({})
  const [result, setResult] = useState<Result | null>(null)
  const [unmeasured, setUnmeasured] = useState<UnmeasuredProduct[]>([])
  const [dialog, setDialog] = useState<'create' | 'edit' | 'archive' | null>(null)

  const vehicle = vehicles.data?.find((v) => v.id === pickedVehicle)
  // Only orders that are still on the list: a shipped one must not stay in the request unseen.
  const route = (orders.data ?? [])
    .filter((o) => Number(stops[o.id]) >= 1)
    .map((o) => ({ orderId: o.id, stop: Math.floor(Number(stops[o.id])) }))
  const failed = [warehouses, vehicles, orders].find((q) => q.isError)

  const run = async (options: Partial<LoadingRequest>) => {
    try {
      const next = await calculate.mutateAsync({ vehicleId: pickedVehicle, orders: route, ...options })
      if (next.taskId) setStops({})
      setResult(next.taskId ? null : next)
    } catch (err) {
      setUnmeasured(unmeasuredProducts(err))
    }
  }

  const tryChange = ({ vehicleId, withoutOrderId }: { vehicleId?: string; withoutOrderId?: string }) => {
    if (vehicleId) setPickedVehicle(vehicleId)
    if (withoutOrderId) setStops({ ...stops, [withoutOrderId]: '' })
    void run({
      dryRun: true,
      vehicleId: vehicleId ?? pickedVehicle,
      orders: route.filter((o) => o.orderId !== withoutOrderId),
    })
  }

  const columns = [
    { key: 'orderNumber', header: 'Заказ' },
    { key: 'customerName', header: 'Клиент' },
    { key: 'status', header: 'Статус', render: (o: Order) => ORDER_STATUS_LABELS[o.status] },
    {
      key: 'stop',
      header: 'Точка маршрута',
      render: (o: Order) => (
        <Input
          id={`stop-${o.id}`}
          type="number"
          min={1}
          step={1}
          className="w-24"
          aria-label={`Точка маршрута для ${o.orderNumber}`}
          value={stops[o.id] ?? ''}
          disabled={calculate.isPending}
          onChange={(e) => {
            setResult(null)
            setStops({ ...stops, [o.id]: e.target.value })
          }}
        />
      ),
    },
  ]

  return (
    <section aria-label="Погрузка машины" className="space-y-6 p-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-2xl font-bold text-[color:var(--ds-color-text-primary)]">Погрузка машины</h1>
        {list && list.length > 0 && (
          <Select
            label="Склад"
            value={warehouseId}
            disabled={calculate.isPending}
            onChange={(e) => {
              setResult(null)
              setStops({})
              setWarehouse(e.target.value)
            }}
          >
            {list.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        )}
      </div>
      {failed ? (
        <ErrorState action={<Button variant="secondary" onClick={() => failed.refetch()}>Повторить</Button>} />
      ) : !vehicles.data || (!!warehouseId && !orders.data) ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <>
          <Card>
            <CardHeader><h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">Машина</h2></CardHeader>
            <CardContent>
              <div className="flex flex-wrap items-end gap-3">
                <Select
                  label="Из справочника"
                  value={pickedVehicle}
                  disabled={calculate.isPending}
                  onChange={(e) => {
                    setResult(null)
                    setPickedVehicle(e.target.value)
                  }}
                >
                  <option value="">{vehicles.data.length ? 'Выберите машину' : 'Справочник пуст'}</option>
                  {vehicles.data.map((v) => (
                    <option key={v.id} value={v.id}>
                      {`${[v.name, v.plate].filter(Boolean).join(', ')}: ${v.length} × ${v.width} × ${v.height} см, ${v.maxPayloadKg} кг`}
                    </option>
                  ))}
                </Select>
                {canEdit && (
                  <>
                    <Button write variant="secondary" onClick={() => setDialog('create')}>
                      <Plus aria-hidden className="h-4 w-4" /> Добавить
                    </Button>
                    {vehicle && (
                      <>
                        <Button write variant="secondary" onClick={() => setDialog('edit')}>
                          <Pencil aria-hidden className="h-4 w-4" /> Изменить
                        </Button>
                        <Button write variant="ghost" onClick={() => setDialog('archive')}>
                          <Trash2 aria-hidden className="h-4 w-4" /> Убрать
                        </Button>
                      </>
                    )}
                  </>
                )}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">Заказы</h2></CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
                Укажите, какой по счёту будет доставка: 1 для первой точки. Заказы на один адрес получают одинаковый номер. Пустое поле: заказ не грузим.
              </p>
              <Table
                caption="Заказы, готовые к погрузке"
                columns={columns}
                data={orders.data ?? []}
                keyExtractor={(o) => o.id}
                emptyMessage="Собранных заказов на этом складе нет"
              />
              {canEdit && (
                <Button
                  write
                  disabled={!vehicle || !route.length}
                  loading={calculate.isPending && !result}
                  onClick={() => run({ dryRun: true })}
                >
                  <Calculator aria-hidden className="h-4 w-4" /> Рассчитать погрузку
                </Button>
              )}
            </CardContent>
          </Card>
          {result && workload.isLoadingError && (
            <QueryError query={workload} title="Не удалось загрузить список сотрудников" className="py-4" />
          )}
          {result && (
            <LoadingResult
              result={result}
              staff={staff}
              busy={calculate.isPending}
              onSend={run}
              onTry={tryChange}
            />
          )}
        </>
      )}
      {(dialog === 'create' || (dialog === 'edit' && vehicle)) && (
        <VehicleForm
          vehicle={dialog === 'edit' ? vehicle : undefined}
          busy={saveVehicle.isPending}
          onSave={async (data) => {
            const saved = await saveVehicle.mutateAsync({ id: dialog === 'edit' ? vehicle?.id : undefined, data })
            setResult(null)
            setPickedVehicle(saved.id)
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog === 'archive' && vehicle && (
        <Modal open onClose={() => setDialog(null)} title="Убрать машину?" size="sm">
          <div className="space-y-4 p-6">
            <p className="text-sm text-[color:var(--ds-color-text-primary)]">
              {`${[vehicle.name, vehicle.plate].filter(Boolean).join(', ')} исчезнет из списка. Выданные задания на погрузку останутся.`}
            </p>
            <div className="flex justify-end gap-3">
              <Button variant="secondary" onClick={() => setDialog(null)}>Отмена</Button>
              <Button
                variant="danger"
                loading={archiveVehicle.isPending}
                onClick={() =>
                  archiveVehicle.mutate(vehicle.id, {
                    onSuccess: () => {
                      setResult(null)
                      setPickedVehicle('')
                      setDialog(null)
                    },
                  })
                }
              >
                Убрать
              </Button>
            </div>
          </div>
        </Modal>
      )}
      {unmeasured.length > 0 && (
        <MeasureForm
          products={unmeasured}
          busy={saveMeasures.isPending}
          onSave={async (measures) => {
            await saveMeasures.mutateAsync(measures)
            void run({ dryRun: true })
          }}
          onClose={() => setUnmeasured([])}
        />
      )}
    </section>
  )
}
