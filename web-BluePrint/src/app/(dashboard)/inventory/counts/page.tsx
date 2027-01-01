'use client'

import { useRef, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import {
  useStockCount,
  useStockCountCommand,
  useStockCounts,
  type StockCount,
  type StockCountLine,
  type StockCountStatus,
} from '@/features/inventory/api/stock-counts'
import { errorMessage } from '@/features/micro/lib/format'
import { useWarehouses, useZones } from '@/features/warehouses/api/use-warehouses'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { Role } from '@/entities/auth/types'
import { useHasRole } from '@/shared/hooks/use-permissions'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card } from '@/shared/ui/card'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { EmptyState } from '@/shared/ui/empty-state'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'
import { QueryError } from '@/shared/ui/query-error'
import { Select } from '@/shared/ui/select'
import { TableSkeleton } from '@/shared/ui/skeleton'
import { Table } from '@/shared/ui/table'
import { formatDate, formatDateTime } from '@/shared/lib/format'
import toast from 'react-hot-toast'

const STATUS: Record<StockCountStatus, { label: string; variant: 'in-progress' | 'completed' | 'cancelled' }> = {
  OPEN: { label: 'Открыта', variant: 'in-progress' },
  CLOSED: { label: 'Закрыта', variant: 'completed' },
  CANCELLED: { label: 'Отменена', variant: 'cancelled' },
}

export default function StockCountsPage() {
  const { selectedWarehouseId, setWarehouse } = useAuthStore()
  const canCount = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  const warehouseId = selectedWarehouseId ?? ''
  const warehousesQuery = useWarehouses()
  const zonesQuery = useZones(warehouseId)
  const listQuery = useStockCounts(warehouseId)
  const command = useStockCountCommand(warehouseId)
  const [zoneId, setZoneId] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)
  const createId = useRef<string | null>(null)
  const failed = [warehousesQuery, listQuery].find((q) => q.isLoadingError)

  const create = () => {
    createId.current ??= crypto.randomUUID()
    command.mutate(
      { action: 'create', commandId: createId.current, zoneId: zoneId || undefined },
      {
        onSuccess: (sheet) => {
          createId.current = null
          setOpenId(sheet.id)
        },
        onError: (error) => toast.error(errorMessage(error)),
      },
    )
  }

  const columns = [
    { key: 'createdAt', header: 'Открыта', render: (s: StockCount) => `${formatDateTime(s.createdAt)}, ${s.createdBy ?? '—'}` },
    { key: 'zoneCode', header: 'Зона', render: (s: StockCount) => s.zoneCode ?? 'Весь склад' },
    { key: 'status', header: 'Статус', render: (s: StockCount) => <Badge variant={STATUS[s.status].variant}>{STATUS[s.status].label}</Badge> },
    { key: 'counted', header: 'Пересчитано', render: (s: StockCount) => `${s.counted} из ${s.lines}` },
    { key: 'discrepancies', header: 'Расхождений' },
    {
      key: 'open',
      header: '',
      render: (s: StockCount) => (
        <Button size="sm" variant="secondary" onClick={() => setOpenId(s.id)}>
          {s.status === 'OPEN' && canCount ? 'Считать' : 'Смотреть'}
        </Button>
      ),
    },
  ]

  return (
    <div className="space-y-6 p-6">
      <Link href="/inventory/audit" className="flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-700 dark:text-neutral-400">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Инвентаризация
      </Link>
      <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">Ведомости пересчёта</h1>

      <Card className="flex flex-wrap items-end gap-3 p-4">
        <Select
          label="Склад"
          value={warehouseId}
          onChange={(event) => {
            setWarehouse(event.target.value)
            setZoneId('')
            setOpenId(null)
          }}
        >
          <option value="">Выберите склад</option>
          {warehousesQuery.data?.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </Select>
        <Select label="Зона" value={zoneId} disabled={!warehouseId} onChange={(event) => setZoneId(event.target.value)}>
          <option value="">Весь склад</option>
          {zonesQuery.data?.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
        </Select>
        {canCount && (
          <Button write disabled={!warehouseId} loading={command.isPending} onClick={create}>
            Открыть ведомость
          </Button>
        )}
      </Card>

      {openId && <Sheet key={openId} warehouseId={warehouseId} id={openId} onClose={() => setOpenId(null)} />}

      <Card>
        {failed ? (
          <QueryError query={failed} />
        ) : !warehouseId ? (
          <EmptyState title="Выберите склад" />
        ) : listQuery.isLoading ? (
          <TableSkeleton rows={4} cols={6} />
        ) : (
          <Table caption="Ведомости пересчёта" columns={columns} data={listQuery.data ?? []} keyExtractor={(s) => s.id} emptyMessage="Ведомостей пока нет" />
        )}
      </Card>
    </div>
  )
}

function Sheet({ warehouseId, id, onClose }: { warehouseId: string; id: string; onClose: () => void }) {
  const canCount = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  const query = useStockCount(warehouseId, id)
  const command = useStockCountCommand(warehouseId)
  // The system quantity is kept with what was typed: the server refuses the entry if the stock has moved since.
  const [typed, setTyped] = useState<Record<string, { value: string; seen: number }>>({})
  const [error, setError] = useState<string | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const sheet = query.data
  if (query.isLoadingError) return <QueryError query={query} />
  if (!sheet) return <TableSkeleton rows={6} cols={5} />

  const open = sheet.status === 'OPEN' && canCount
  // A number typed or recorded against another stock is not shown as the answer: the line must be counted again.
  const valueOf = (line: StockCountLine) => {
    const entry = typed[line.id]
    if (entry?.seen === line.currentQuantity) return entry.value
    return line.countedQuantity === null || line.expectedQuantity !== line.currentQuantity ? '' : String(line.countedQuantity)
  }
  const entries = sheet.items
    .filter((line) => typed[line.id]?.seen === line.currentQuantity && /^\d+$/.test(typed[line.id].value))
    .map((line) => ({ lineId: line.id, countedQuantity: Number(typed[line.id].value), expectedQuantity: line.currentQuantity }))
  const complete = sheet.items.every((line) => line.countedQuantity !== null && line.expectedQuantity === line.currentQuantity)

  const run = (payload: Parameters<typeof command.mutate>[0], done: string) => {
    setError(null)
    command.mutate(payload, {
      onSuccess: () => {
        setTyped({})
        toast.success(done)
      },
      onError: (failure) => setError(errorMessage(failure)),
    })
  }

  const columns = [
    { key: 'cellCode', header: 'Ячейка', render: (l: StockCountLine) => <span className="font-mono-sku">{l.cellCode ?? 'Без ячейки'}</span> },
    {
      key: 'product',
      header: 'Товар',
      render: (l: StockCountLine) => (
        <div>
          <p className="font-medium">{l.productName}</p>
          <p className="font-mono-sku text-xs text-neutral-500 dark:text-neutral-400">
            {[
              l.sku,
              l.lotNumber && `партия ${l.lotNumber}`,
              l.serialNumber && `серия ${l.serialNumber}`,
              l.expiryDate && `до ${formatDate(l.expiryDate)}`,
            ].filter(Boolean).join(' · ')}
          </p>
        </div>
      ),
    },
    {
      key: 'expected',
      header: 'По учёту',
      render: (l: StockCountLine) =>
        open && l.currentQuantity !== l.expectedQuantity
          ? `${l.currentQuantity} (было ${l.expectedQuantity})`
          : l.expectedQuantity,
    },
    {
      key: 'counted',
      header: 'Факт',
      render: (l: StockCountLine) =>
        open ? (
          <Input
            type="number"
            min="0"
            aria-label={`Факт: ${l.productName}, ${l.cellCode ?? 'без ячейки'}`}
            className="w-24"
            value={valueOf(l)}
            onChange={(event) =>
              setTyped((prev) => ({ ...prev, [l.id]: { value: event.target.value, seen: l.currentQuantity } }))
            }
          />
        ) : (
          l.countedQuantity ?? '—'
        ),
    },
    {
      key: 'difference',
      header: 'Расхождение',
      render: (l: StockCountLine) => {
        if (l.countedQuantity === null) return <Badge>Не считали</Badge>
        const delta = l.countedQuantity - l.expectedQuantity
        if (delta === 0) return <Badge variant="active">Сходится</Badge>
        return <Badge variant="failed">{delta > 0 ? `Излишек ${delta}` : `Недостача ${-delta}`}</Badge>
      },
    },
  ]

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-neutral-100 px-4 py-3 dark:border-neutral-700">
        <div>
          <h2 className="font-semibold text-neutral-900 dark:text-neutral-100">
            Ведомость от {formatDateTime(sheet.createdAt)} <Badge variant={STATUS[sheet.status].variant}>{STATUS[sheet.status].label}</Badge>
          </h2>
          <p className="text-xs text-neutral-500 dark:text-neutral-400">
            Пересчитано {sheet.counted} из {sheet.lines}, расхождений {sheet.discrepancies}
            {sheet.closedAt && ` · закрыл(а) ${sheet.closedBy ?? '—'}, ${formatDateTime(sheet.closedAt)}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {open && (
            <>
              <Button write size="sm" disabled={!entries.length} loading={command.isPending} onClick={() => run({ action: 'entries', id, entries }, 'Пересчёт записан')}>
                Записать ({entries.length})
              </Button>
              <Button
                write
                size="sm"
                variant="success"
                disabled={!complete || entries.length > 0}
                loading={command.isPending}
                onClick={() => setConfirming(true)}
              >
                Закрыть ведомость
              </Button>
              <Button write size="sm" variant="danger" loading={command.isPending} onClick={() => setCancelling(true)}>
                Отменить ведомость
              </Button>
            </>
          )}
          <Button size="sm" variant="secondary" onClick={onClose}>Свернуть</Button>
        </div>
      </div>
      {error && <p role="alert" className="px-4 py-3 text-sm text-danger-700 dark:text-danger-400">{error}</p>}
      <Table caption="Строки ведомости" columns={columns} data={sheet.items} keyExtractor={(l) => l.id} />

      <ConfirmDialog
        open={cancelling}
        onClose={() => setCancelling(false)}
        onConfirm={() => run({ action: 'cancel', id }, 'Ведомость отменена')}
        title="Отменить ведомость?"
        confirmLabel="Отменить ведомость"
        danger
      >
        Записанный пересчёт не попадёт в остатки, продолжить эту ведомость будет нельзя.
      </ConfirmDialog>

      <Modal open={confirming} onClose={() => setConfirming(false)} title="Закрыть ведомость" size="sm">
        <div className="space-y-4 p-6 text-sm text-neutral-700 dark:text-neutral-200">
          <p>
            {sheet.discrepancies
              ? `Остатки изменятся по ${sheet.discrepancies} поз. Каждое расхождение попадёт в историю движений как корректировка.`
              : 'Расхождений нет, остатки не изменятся.'}
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirming(false)}>Назад</Button>
            <Button
              onClick={() => {
                setConfirming(false)
                run({ action: 'close', id }, 'Ведомость закрыта')
              }}
            >
              Закрыть
            </Button>
          </div>
        </div>
      </Modal>
    </Card>
  )
}
