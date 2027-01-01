'use client'

import Link from 'next/link'
import { useState, useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { inventoryKeys, useInventory } from '@/features/inventory/api/use-inventory'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { useWarehouses } from '@/features/warehouses/api/use-warehouses'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { MovementHistory } from '@/widgets/inventory/movement-history'
import { Button } from '@/shared/ui/button'
import { Select } from '@/shared/ui/select'
import { Badge } from '@/shared/ui/badge'
import { Card } from '@/shared/ui/card'
import { TableSkeleton } from '@/shared/ui/skeleton'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { EmptyState } from '@/shared/ui/empty-state'
import { QueryError } from '@/shared/ui/query-error'
import { SearchInput } from '@/shared/ui/search-input'
import { ListSearchNote } from '@/shared/ui/list-search-note'
import { listTotal } from '@/shared/lib/all-pages'
import { useListSearch } from '@/shared/lib/use-list-search'
import type { InventoryItem } from '@/entities/inventory/types'
import { ClipboardCheck, AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react'
import toast from 'react-hot-toast'

interface AuditRow {
  item: InventoryItem
  physicalCount: string   // raw input string
  adjusted: boolean
}

/** Reads the API error body. A version conflict stays a visible row error. */
function adjustmentFailureText(error: unknown): string {
  const data = (error as { response?: { data?: { message?: unknown } } }).response?.data
  const raw = data?.message
  if (Array.isArray(raw)) {
    const text = raw.map(String).filter((part) => part.trim().length > 0).join('; ')
    if (text) return text
  }
  if (typeof raw === 'string' && raw.trim()) return raw
  return 'Ошибка корректировки'
}

export default function InventoryAuditPage() {
  const warehousesQuery = useWarehouses()
  const warehouses = warehousesQuery.data
  const { selectedWarehouseId, setWarehouse } = useAuthStore()
  const inventoryQuery = useInventory(selectedWarehouseId ?? '')
  const { data: items, isLoading, refetch } = inventoryQuery
  const failed = [warehousesQuery, inventoryQuery].find((q) => q.isLoadingError)

  const queryClient = useQueryClient()
  const [search, setSearch] = useState('')
  const { rows: found, server } = useListSearch(
    items ?? [],
    search,
    (item, q) => [item.product?.name, item.product?.sku, item.cell?.code].some((text) => text?.toLowerCase().includes(q)),
    {
      key: inventoryKeys.inventory(selectedWarehouseId ?? ''),
      load: (page) => inventoryApi.listInventory(selectedWarehouseId ?? '', page),
    },
  )

  const [auditMap, setAuditMap] = useState<Record<string, AuditRow>>({})
  const [submitting, setSubmitting] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})

  useEffect(() => {
    setAuditMap({})
    setRowErrors({})
  }, [selectedWarehouseId])

  // Build current audit rows by merging server data with local counts
  const rows = found.map<AuditRow>((item) => auditMap[item.id] ?? {
    item,
    physicalCount: String(item.quantity),
    adjusted: false,
  })

  // An emptied field is «not counted»: Number('') is 0 and would write the whole stock off.
  // Every counted row, also one the search hides now.
  const discrepancies = Object.values(auditMap).filter(
    (r) => /^\d+$/.test(r.physicalCount) && Number(r.physicalCount) !== r.item.quantity && !r.adjusted,
  )

  const setPhysicalCount = (item: InventoryItem, value: string) => {
    setAuditMap((prev) => ({
      ...prev,
      [item.id]: {
        item: prev[item.id]?.item ?? item,
        physicalCount: value,
        adjusted: false,
      },
    }))
  }

  const applyAdjustments = async () => {
    if (!selectedWarehouseId) return
    const toAdjust = discrepancies
    if (!toAdjust.length) {
      toast('Нет расхождений для корректировки')
      return
    }

    setSubmitting(true)
    const errors: Record<string, string> = {}
    let successCount = 0

    for (const row of toAdjust) {
      const actualQuantity = Number(row.physicalCount)
      if (actualQuantity === row.item.quantity) continue
      try {
        await inventoryApi.adjust({
          inventoryItemId: row.item.id,
          warehouseId: selectedWarehouseId,
          expectedQuantity: row.item.quantity,
          actualQuantity,
          reason: `Инвентаризация: ${row.item.quantity} → ${actualQuantity}`,
        })
        setAuditMap((prev) => ({
          ...prev,
          [row.item.id]: { ...prev[row.item.id], item: row.item, physicalCount: row.physicalCount, adjusted: true },
        }))
        successCount++
      } catch (error) {
        errors[row.item.id] = adjustmentFailureText(error)
        setAuditMap((prev) => ({
          ...prev,
          [row.item.id]: {
            item: prev[row.item.id]?.item ?? row.item,
            physicalCount: prev[row.item.id]?.physicalCount ?? row.physicalCount,
            adjusted: false,
          },
        }))
      }
    }

    setSubmitting(false)
    setRowErrors(errors)

    if (Object.keys(errors).length === 0) {
      toast.success(`Скорректировано позиций: ${successCount}`)
    } else {
      toast.error(`Ошибок: ${Object.keys(errors).length}, успешно: ${successCount}`)
    }
    // A refused row takes the new stock of the server, so that the count can be checked and sent again.
    const { data: listed } = await refetch()
    const fresh = [...(listed ?? [])]
    for (const { item } of toAdjust) {
      if (!errors[item.id] || fresh.some((i) => i.id === item.id)) continue
      // Beyond the loaded list. A failed look-up leaves the row as it is.
      const answer = await inventoryApi
        .listInventory(selectedWarehouseId, { search: item.cell?.code ?? item.product?.sku, limit: 100 })
        .catch(() => null)
      fresh.push(...(answer?.items ?? []))
    }
    queryClient.invalidateQueries({ queryKey: [...inventoryKeys.inventory(selectedWarehouseId), 'beyond'] })
    setAuditMap((prev) => {
      const next = { ...prev }
      for (const item of fresh) {
        if (errors[item.id] && next[item.id]) next[item.id] = { ...next[item.id], item }
      }
      return next
    })
  }

  const resetAudit = () => {
    setAuditMap({})
    setRowErrors({})
    toast('Данные инвентаризации сброшены')
  }

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100 flex items-center gap-2">
            <ClipboardCheck className="h-6 w-6 text-primary-600" />
            Инвентаризация
          </h1>
          <p className="text-sm text-neutral-500 mt-0.5">
            Сверьте фактические остатки и примените корректировки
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
          <Link
            href="/inventory/counts"
            className="inline-flex items-center gap-1.5 h-8 px-3 text-sm font-medium rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-700 transition-colors"
          >
            <ClipboardCheck className="h-4 w-4" />
            Ведомости
          </Link>
          <Button variant="secondary" size="sm" onClick={resetAudit}>
            <RefreshCw className="h-4 w-4" />
            Сбросить
          </Button>
          {discrepancies.length > 0 && (
            <Button write onClick={() => setConfirming(true)} loading={submitting}>
              <CheckCircle2 className="h-4 w-4" />
              Применить корректировки ({discrepancies.length})
            </Button>
          )}
        </div>
      </div>

      {Object.keys(rowErrors).length > 0 && (
        <div className="rounded-lg border border-danger-500 bg-danger-50 p-3 text-sm text-danger-700 dark:bg-danger-950 dark:text-danger-400">
          {Object.entries(rowErrors).map(([itemId, error]) => (
            <p key={itemId}>{error}</p>
          ))}
        </div>
      )}

      {/* Summary cards */}
      {!failed && <div className="grid gap-4 sm:grid-cols-3">
        <Card className="p-4 flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-primary-50 flex items-center justify-center shrink-0">
            <ClipboardCheck className="h-5 w-5 text-primary-600" />
          </div>
          <div>
            <p className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">{listTotal(items?.length ?? 0)}</p>
            <p className="text-xs text-neutral-500">Позиций всего</p>
          </div>
        </Card>
        <Card className="p-4 flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-warning-50 flex items-center justify-center shrink-0">
            <AlertTriangle className="h-5 w-5 text-warning-600" />
          </div>
          <div>
            <p className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">{discrepancies.length}</p>
            <p className="text-xs text-neutral-500">Расхождений</p>
          </div>
        </Card>
        <Card className="p-4 flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-success-50 flex items-center justify-center shrink-0">
            <CheckCircle2 className="h-5 w-5 text-success-600" />
          </div>
          <div>
            <p className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">
              {Object.values(auditMap).filter((r) => r.adjusted).length}
            </p>
            <p className="text-xs text-neutral-500">Скорректировано</p>
          </div>
        </Card>
      </div>}

      {/* Audit table */}
      <Card>
        <div className="px-4 py-3 border-b border-neutral-100 dark:border-neutral-700">
          <h3 className="text-sm font-semibold text-neutral-700 dark:text-neutral-200">Список позиций</h3>
          <p className="text-xs text-neutral-400 mt-0.5">
            Введите фактическое количество. Расхождения подсвечиваются автоматически.
          </p>
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Поиск по товару, артикулу, ячейке..."
            className="mt-3 max-w-sm"
          />
          <ListSearchNote server={server} />
        </div>

        {failed ? (
          <QueryError query={failed} />
        ) : !selectedWarehouseId ? (
          <EmptyState title="Выберите склад" description="Выберите склад для начала инвентаризации" />
        ) : isLoading || (server.isLoading && !rows.length) ? (
          <TableSkeleton rows={10} cols={5} />
        ) : !rows.length ? (
          search ? <EmptyState title="Ничего не найдено" description="Измените поиск" /> : <EmptyState title="Нет остатков" description="В выбранном складе нет товаров на остатках" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-neutral-100 dark:border-neutral-700 bg-neutral-50 dark:bg-neutral-900/40">
                  <th className="px-4 py-2.5 text-left text-xs font-medium text-neutral-500 uppercase tracking-wide">Товар</th>
                  <th className="px-4 py-2.5 text-left text-xs font-medium text-neutral-500 uppercase tracking-wide">Ячейка</th>
                  <th className="px-4 py-2.5 text-right text-xs font-medium text-neutral-500 uppercase tracking-wide">По учёту</th>
                  <th className="px-4 py-2.5 text-right text-xs font-medium text-neutral-500 uppercase tracking-wide">Факт</th>
                  <th className="px-4 py-2.5 text-right text-xs font-medium text-neutral-500 uppercase tracking-wide">Расхождение</th>
                  <th className="px-4 py-2.5 text-center text-xs font-medium text-neutral-500 uppercase tracking-wide">Статус</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-50 dark:divide-neutral-700">
                {rows.map((row) => {
                  const phys = Number(row.physicalCount)
                  const valid = /^\d+$/.test(row.physicalCount)
                  const delta = valid ? phys - row.item.quantity : null
                  const hasDiscrepancy = delta !== null && delta !== 0

                  return (
                    <tr
                      key={row.item.id}
                      className={[
                        'hover:bg-neutral-50 dark:hover:bg-neutral-700/50 transition-colors',
                        row.adjusted ? 'bg-success-50/40 dark:bg-success-950/40' : hasDiscrepancy ? 'bg-warning-50/40 dark:bg-warning-950/40' : '',
                      ].join(' ')}
                    >
                      <td className="px-4 py-2.5">
                        <p className="font-medium text-neutral-800 dark:text-neutral-100">
                          {row.item.product?.name ?? row.item.productId}
                        </p>
                        <p className="text-xs text-neutral-400 font-mono">
                          {row.item.product?.sku ?? ''}
                        </p>
                        {rowErrors[row.item.id] && (
                          <p role="alert" className="text-xs text-danger-700 mt-1">
                            {rowErrors[row.item.id]}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="font-mono whitespace-nowrap text-xs bg-neutral-100 dark:bg-neutral-700 px-1.5 py-0.5 rounded">
                          {row.item.cell?.code ?? row.item.cellId ?? '—'}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-medium text-neutral-700 dark:text-neutral-300">
                        {row.item.quantity}
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        <input
                          type="number"
                          min="0"
                          aria-label={`Факт: ${row.item.product?.name ?? row.item.productId}, ячейка ${row.item.cell?.code ?? '—'}`}
                          value={row.physicalCount}
                          onChange={(e) => setPhysicalCount(row.item, e.target.value)}
                          disabled={row.adjusted}
                          className={[
                            'w-20 text-right text-sm font-medium border rounded px-2 py-1 focus:outline-none focus:ring-2 dark:bg-neutral-800 dark:text-neutral-100',
                            row.adjusted
                              ? 'bg-neutral-50 dark:bg-neutral-900/40 text-neutral-400 border-neutral-100 dark:border-neutral-700 cursor-not-allowed'
                              : hasDiscrepancy
                              ? 'border-warning-500 focus:ring-warning-500 bg-warning-50 dark:bg-warning-950'
                              : 'border-neutral-200 dark:border-neutral-700 focus:ring-primary-300',
                          ].join(' ')}
                        />
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {delta !== null && delta !== 0 && (
                          <span className={`font-bold text-sm ${delta > 0 ? 'text-success-600' : 'text-danger-600'}`}>
                            {delta > 0 ? '+' : ''}{delta}
                          </span>
                        )}
                        {delta === 0 && (
                          <span className="text-neutral-400 text-sm">0</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-center">
                        {row.adjusted ? (
                          <Badge variant="active">Исправлено</Badge>
                        ) : hasDiscrepancy ? (
                          <Badge variant="failed">Расхождение</Badge>
                        ) : (
                          <Badge variant="completed">{valid ? 'Сходится' : 'Не считали'}</Badge>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={applyAdjustments}
        title="Применить корректировки?"
        confirmLabel="Применить"
      >
        Остатки изменятся по позициям: {discrepancies.length}. Каждое изменение попадёт в историю движений.
      </ConfirmDialog>

      {/* Movement history below audit table */}
      {selectedWarehouseId && (
        <MovementHistory
          warehouseId={selectedWarehouseId}
          limit={30}
          title="Последние движения"
        />
      )}
    </div>
  )
}
