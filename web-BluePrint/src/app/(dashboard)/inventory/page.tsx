'use client'

import { useState, useEffect, useRef } from 'react'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { inventoryKeys, useInventory, useMoveInventory } from '@/features/inventory/api/use-inventory'
import { useWarehouses } from '@/features/warehouses/api/use-warehouses'
import { Card } from '@/shared/ui/card'
import { Table } from '@/shared/ui/table'
import { TableSkeleton } from '@/shared/ui/skeleton'
import { EmptyState } from '@/shared/ui/empty-state'
import { QueryError } from '@/shared/ui/query-error'
import { Button } from '@/shared/ui/button'
import { Input } from '@/shared/ui/input'
import { Modal } from '@/shared/ui/modal'
import { Select } from '@/shared/ui/select'
import { SearchInput } from '@/shared/ui/search-input'
import type { InventoryItem } from '@/entities/inventory/types'
import { MovementType } from '@/entities/inventory/types'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { errorMessage } from '@/features/micro/lib/format'
import { useHasRole } from '@/shared/hooks/use-permissions'
import { Role } from '@/entities/auth/types'
import { listTotal } from '@/shared/lib/all-pages'
import { useListSearch } from '@/shared/lib/use-list-search'
import { ListSearchNote } from '@/shared/ui/list-search-note'
import { AlertTriangle, ArrowLeftRight, Barcode, ClipboardCheck, History } from 'lucide-react'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { moveSchema } from './form-schema'
import Link from 'next/link'
import { ScanDialog } from '@/widgets/inventory/scan-dialog'
import { MovementHistory } from '@/widgets/inventory/movement-history'

type MoveForm = z.infer<typeof moveSchema>

export default function InventoryPage() {
  const warehousesQuery = useWarehouses()
  const warehouses = warehousesQuery.data
  const { selectedWarehouseId, setWarehouse } = useAuthStore()
  const [search, setSearch] = useState('')
  const [scanOpen, setScanOpen] = useState(false)
  const [selectedItem, setSelectedItem] = useState<InventoryItem | null>(null)

  const canAdjust = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  const canMove = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER)
  const moveInventory = useMoveInventory()
  // One id per opened form: pressing again after a lost answer does not move the goods twice.
  const moveCommand = useRef('')
  useEffect(() => {
    if (selectedItem) moveCommand.current = crypto.randomUUID()
  }, [selectedItem])

  const moveForm = useForm<z.input<typeof moveSchema>, unknown, MoveForm>({
    resolver: zodResolver(moveSchema),
    defaultValues: { toCell: '', quantity: 1, notes: '' },
  })

  useEffect(() => {
    if (!selectedWarehouseId && warehouses?.length) {
      setWarehouse(warehouses[0].id)
    }
  }, [warehouses, selectedWarehouseId, setWarehouse])

  const warehouseId = selectedWarehouseId ?? ''
  const inventoryQuery = useInventory(warehouseId)
  const { data: items, isLoading } = inventoryQuery
  const failed = [warehousesQuery, inventoryQuery].find((q) => q.isLoadingError)

  const { rows, server } = useListSearch(
    items ?? [],
    search,
    (item, q) => [item.product?.name, item.product?.sku, item.cell?.code].some((text) => text?.toLowerCase().includes(q)),
    { key: inventoryKeys.inventory(warehouseId), load: (page) => inventoryApi.listInventory(warehouseId, page) },
  )
  // The opened form follows the list: after a refusal it shows what is free now.
  const source = selectedItem && (rows.find((item) => item.id === selectedItem.id) ?? selectedItem)
  // A move leaves an empty row in the old cell.
  const filtered = rows.filter((item) => item.quantity || item.reservedQuantity)

  const closeMove = () => { setSelectedItem(null); moveForm.reset() }

  const onMove = async ({ toCell, ...data }: MoveForm) => {
    if (!source) return
    if (data.quantity > source.availableQuantity) {
      moveForm.setError('quantity', { message: `Доступно только ${source.availableQuantity}` }, { shouldFocus: true })
      return
    }
    // People know the code on the cell label; the server takes its id.
    let toCellId: string | undefined
    try {
      toCellId = (await inventoryApi.scan(toCell, warehouseId)).cellId
    } catch (error) {
      moveForm.setError('toCell', { message: errorMessage(error) })
      return
    }
    if (!toCellId) {
      moveForm.setError('toCell', { message: `Это не ячейка: ${toCell}` })
      return
    }
    moveInventory.mutate(
      {
        ...data,
        inventoryItemId: source.id,
        fromCellId: source.cellId,
        toCellId,
        type: MovementType.TRANSFER,
        warehouseId,
        commandId: moveCommand.current,
      },
      { onSuccess: closeMove },
    )
  }

  const columns = [
    {
      key: 'productId' as const,
      header: 'Товар',
      render: (row: InventoryItem) => (
        <div>
          <p className="font-medium text-neutral-900 dark:text-neutral-100">{row.product?.name ?? row.productId}</p>
          {row.product?.sku && (
            <p className="text-xs font-mono-sku text-neutral-400">{row.product.sku}</p>
          )}
        </div>
      ),
    },
    {
      key: 'cellId' as const,
      header: 'Ячейка',
      render: (row: InventoryItem) => (
        <span className="font-mono-sku whitespace-nowrap text-sm">{row.cell?.code ?? '—'}</span>
      ),
    },
    {
      key: 'quantity' as const,
      header: 'Кол-во',
      render: (row: InventoryItem) => <span className="font-semibold">{row.quantity}</span>,
    },
    {
      key: 'reservedQuantity' as const,
      header: 'Резерв',
      render: (row: InventoryItem) => (
        <span className="text-[color:var(--ds-color-status-warning-text)]">{row.reservedQuantity}</span>
      ),
    },
    {
      key: 'availableQuantity' as const,
      header: 'Доступно',
      render: (row: InventoryItem) => (
        <div className="flex items-center gap-1.5">
          {row.availableQuantity === 0 && (
            <AlertTriangle className="h-3.5 w-3.5 text-danger-500" />
          )}
          <span className={row.availableQuantity === 0 ? 'text-[color:var(--ds-color-status-danger-text)] font-medium' : ''}>
            {row.availableQuantity}
          </span>
        </div>
      ),
    },
    {
      key: 'expiryDate' as const,
      header: 'Срок',
      render: (row: InventoryItem) =>
        row.expiryDate ? (
          <span className="text-sm text-neutral-500">
            {new Date(row.expiryDate).toLocaleDateString('ru-RU')}
          </span>
        ) : (
          <span className="text-neutral-400">—</span>
        ),
    },
    {
      key: 'id' as const,
      header: '',
      className: 'w-10',
      // Goods without a cell are placed in receiving: a move needs a source cell.
      render: (row: InventoryItem) => canMove && row.cellId && (
        <Button
          write
          variant="ghost"
          size="icon-sm"
          title="Переместить"
          aria-label={`Переместить: ${row.product?.name ?? row.productId}, ячейка ${row.cell?.code ?? '—'}`}
          onClick={() => setSelectedItem(row)}
        >
          <ArrowLeftRight className="h-3.5 w-3.5" />
        </Button>
      ),
    },
  ]

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">Остатки</h1>
          <p className="text-sm text-neutral-500 mt-0.5">
            {!failed && `Позиций: ${listTotal(filtered.length)}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Link
            href="/inventory/movements"
            className="inline-flex items-center gap-1.5 h-8 px-3 text-sm font-medium rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-700 transition-colors"
          >
            <History className="h-4 w-4" />
            Движения
          </Link>
          {canAdjust && (<Link
            href="/inventory/audit"
            className="inline-flex items-center gap-1.5 h-8 px-3 text-sm font-medium rounded-md border border-neutral-200 dark:border-neutral-700 bg-white dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-50 dark:hover:bg-neutral-700 transition-colors"
          >
            <ClipboardCheck className="h-4 w-4" />
            Инвентаризация
          </Link>)}
          <Button variant="secondary" size="sm" onClick={() => setScanOpen(true)}>
            <Barcode className="h-4 w-4" />
            Сканировать
          </Button>
          {warehouses && warehouses.length > 0 && (
            <Select
              value={selectedWarehouseId ?? ''}
              onChange={(e) => setWarehouse(e.target.value)}
              aria-label="Склад"
              className="w-52"
            >
              {warehouses.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </Select>
          )}
        </div>
      </div>

      <Card>
        <div className="px-4 py-3 border-b border-neutral-100 dark:border-neutral-700">
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder="Поиск по товару, артикулу, ячейке..."
            className="max-w-sm"
          />
          <ListSearchNote server={server} />
        </div>
        {failed ? (
          <QueryError query={failed} />
        ) : isLoading || (server.isLoading && !filtered.length) ? (
          <TableSkeleton rows={10} cols={7} />
        ) : !filtered.length ? (
          <EmptyState
            title={search ? 'Ничего не найдено' : 'Нет остатков'}
            description={search ? 'Измените поиск' : 'На выбранном складе нет товаров'}
          />
        ) : (
          <Table columns={columns} data={filtered} keyExtractor={(i) => i.id} />
        )}
      </Card>

      {/* Scan barcode dialog (full API integration) */}
      <ScanDialog
        open={scanOpen}
        onClose={() => setScanOpen(false)}
        // The scan answer names cells by id only, the row of the list has the code.
        items={items}
        onSelectItem={canMove ? setSelectedItem : undefined}
      />

      {/* Movement history */}
      {warehouseId && (
        <MovementHistory warehouseId={warehouseId} limit={20} title="Последние движения" />
      )}

      {/* Move inventory modal */}
      <Modal open={!!selectedItem} onClose={closeMove} title="Перемещение товара">
        {source && (
          <form onSubmit={moveForm.handleSubmit(onMove)} noValidate className="p-6 space-y-4">
            <div className="text-sm text-neutral-700 dark:text-neutral-200">
              <p className="font-medium">{source.product?.name ?? source.productId}</p>
              <p className="text-neutral-500 dark:text-neutral-400">
                Из ячейки {source.cell?.code ?? '—'}, доступно {source.availableQuantity}
                {source.reservedQuantity > 0 && `, в резерве ${source.reservedQuantity}`}
                {source.lotNumber && `, партия ${source.lotNumber}`}
              </p>
            </div>
            <Input
              label="Ячейка-назначение (код или штрихкод)"
              placeholder="B-02-01"
              error={moveForm.formState.errors.toCell?.message}
              required
              {...moveForm.register('toCell')}
            />
            <Input
              label="Количество"
              type="number"
              min="1"
              max={source.availableQuantity}
              helperText={source.availableQuantity > 0 ? `Можно перенести часть: от 1 до ${source.availableQuantity}` : 'Свободного товара нет, всё в резерве'}
              error={moveForm.formState.errors.quantity?.message}
              required
              {...moveForm.register('quantity')}
            />
            <Input label="Примечание" placeholder="Причина перемещения..." {...moveForm.register('notes')} />
            <div className="flex justify-end gap-3 pt-2">
              <Button variant="secondary" type="button" onClick={closeMove}>
                Отмена
              </Button>
              <Button write type="submit" loading={moveForm.formState.isSubmitting || moveInventory.isPending}>
                Переместить
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  )
}
