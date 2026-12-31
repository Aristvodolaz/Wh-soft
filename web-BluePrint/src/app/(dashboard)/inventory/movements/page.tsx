'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { inventoryApi, type MovementFilters, type MovementRow } from '@/features/inventory/api/inventory-api'
import { useMovementPages } from '@/features/inventory/api/use-inventory'
import { useUsers } from '@/features/users/api/use-users'
import { useWarehouses, useZones } from '@/features/warehouses/api/use-warehouses'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { MovementType } from '@/entities/inventory/types'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card } from '@/shared/ui/card'
import { EmptyState } from '@/shared/ui/empty-state'
import { Input } from '@/shared/ui/input'
import { QueryError } from '@/shared/ui/query-error'
import { Select } from '@/shared/ui/select'
import { TableSkeleton } from '@/shared/ui/skeleton'
import { Table } from '@/shared/ui/table'
import { formatDate, formatDateTime } from '@/shared/lib/format'
import { movementQuantity } from '@/widgets/inventory/movement-history'
import { nextDay } from './next-day'

/** The types the server writes. */
const TYPES: Partial<Record<MovementType, string>> = {
  [MovementType.INBOUND]: 'Приёмка',
  [MovementType.OUTBOUND]: 'Отгрузка',
  [MovementType.TRANSFER]: 'Перемещение',
  [MovementType.ADJUSTMENT]: 'Корректировка',
  [MovementType.RETURN]: 'Возврат',
  [MovementType.DAMAGED]: 'Брак',
}

const EMPTY = { from: '', to: '', performedBy: '', productId: '', zoneId: '', type: '' }

export default function MovementsPage() {
  const { selectedWarehouseId, setWarehouse } = useAuthStore()
  const warehouseId = selectedWarehouseId ?? ''
  const warehousesQuery = useWarehouses()
  const zonesQuery = useZones(warehouseId)
  const usersQuery = useUsers()
  const [form, setForm] = useState(EMPTY)
  const [productSearch, setProductSearch] = useState('')
  // The catalogue may be long: the server searches it, the list shows the matches.
  const productsQuery = useQuery({
    queryKey: ['products', 'search', productSearch],
    queryFn: () => inventoryApi.listProducts({ search: productSearch, limit: 100 }),
    select: (page) => page.items,
    placeholderData: (previous) => previous,
  })

  const filters: MovementFilters = {
    start: form.from || undefined,
    end_exclusive: form.to ? nextDay(form.to) : undefined,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    performedBy: form.performedBy || undefined,
    productId: form.productId || undefined,
    zoneId: form.zoneId || undefined,
    type: form.type || undefined,
  }
  const query = useMovementPages(warehouseId, filters)
  const rows = query.data?.pages.flatMap((page) => page.items) ?? []
  const failed = [warehousesQuery, query].find((q) => q.isLoadingError)
  const set = (key: keyof typeof EMPTY) => (event: { target: { value: string } }) =>
    setForm((prev) => ({ ...prev, [key]: event.target.value }))

  const columns = [
    { key: 'createdAt', header: 'Когда', render: (m: MovementRow) => formatDateTime(m.createdAt) },
    { key: 'type', header: 'Операция', render: (m: MovementRow) => <Badge>{TYPES[m.type] ?? m.type}</Badge> },
    {
      key: 'product',
      header: 'Товар',
      render: (m: MovementRow) => (
        <div>
          <p className="font-medium">{m.productName ?? '—'}</p>
          <p className="font-mono-sku text-xs text-neutral-500 dark:text-neutral-400">
            {[
              m.sku,
              m.lotNumber && `партия ${m.lotNumber}`,
              m.serialNumber && `серия ${m.serialNumber}`,
              m.expiryDate && `до ${formatDate(m.expiryDate)}`,
            ].filter(Boolean).join(' · ')}
          </p>
        </div>
      ),
    },
    {
      key: 'cells',
      header: 'Откуда → куда',
      render: (m: MovementRow) => (
        <span className="font-mono-sku">{m.fromCellCode ?? '—'} → {m.toCellCode ?? '—'}</span>
      ),
    },
    { key: 'quantity', header: 'Кол-во', className: 'font-semibold whitespace-nowrap', render: movementQuantity },
    { key: 'performer', header: 'Сотрудник', render: (m: MovementRow) => m.performerName ?? '—' },
  ]

  return (
    <div className="space-y-6 p-6">
      <Link href="/inventory" className="flex items-center gap-1 text-sm text-neutral-500 hover:text-neutral-700 dark:text-neutral-400">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Остатки
      </Link>
      <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">История движений</h1>

      <Card className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
        <Select
          label="Склад"
          value={warehouseId}
          onChange={(event) => {
            setWarehouse(event.target.value)
            setForm((prev) => ({ ...prev, zoneId: '' }))
          }}
        >
          <option value="">Выберите склад</option>
          {warehousesQuery.data?.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
        </Select>
        <Input label="С даты" type="date" value={form.from} max={form.to || undefined} onChange={set('from')} />
        <Input label="По дату" type="date" value={form.to} min={form.from || undefined} onChange={set('to')} />
        <Select label="Операция" value={form.type} onChange={set('type')}>
          <option value="">Все операции</option>
          {Object.entries(TYPES).map(([type, label]) => <option key={type} value={type}>{label}</option>)}
        </Select>
        <Select
          label="Сотрудник"
          value={form.performedBy}
          onChange={set('performedBy')}
          error={usersQuery.isError ? 'Список сотрудников недоступен' : undefined}
        >
          <option value="">Все сотрудники</option>
          {usersQuery.data?.map((u) => <option key={u.id} value={u.id}>{u.firstName} {u.lastName}</option>)}
        </Select>
        <Select label="Зона" value={form.zoneId} onChange={set('zoneId')} disabled={!warehouseId}>
          <option value="">Все зоны</option>
          {zonesQuery.data?.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}
        </Select>
        <Input
          label="Найти товар"
          placeholder="Артикул, название или штрихкод"
          value={productSearch}
          onChange={(event) => {
            setProductSearch(event.target.value)
            setForm((prev) => ({ ...prev, productId: '' }))
          }}
        />
        <Select label="Товар" value={form.productId} onChange={set('productId')}>
          <option value="">Все товары</option>
          {productsQuery.data?.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.sku})</option>)}
        </Select>
      </Card>

      <Card>
        {failed ? (
          <QueryError query={failed} />
        ) : !warehouseId ? (
          <EmptyState title="Выберите склад" />
        ) : query.isLoading ? (
          <TableSkeleton rows={8} cols={6} />
        ) : (
          <Table
            caption="История движений"
            columns={columns}
            data={rows}
            keyExtractor={(m) => m.id}
            emptyMessage="Движений с такими условиями нет"
          />
        )}
        {query.hasNextPage && (
          <div className="flex justify-center p-4">
            <Button variant="secondary" loading={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
              Показать ещё
            </Button>
          </div>
        )}
      </Card>
    </div>
  )
}
