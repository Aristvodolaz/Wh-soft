'use client'

import { useState } from 'react'
import { Table } from '@/shared/ui/table'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { SearchInput } from '@/shared/ui/search-input'
import { ListSearchNote } from '@/shared/ui/list-search-note'
import { useListSearch } from '@/shared/lib/use-list-search'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { inventoryKeys } from '@/features/inventory/api/use-inventory'
import { TableSkeleton } from '@/shared/ui/skeleton'
import { EmptyState } from '@/shared/ui/empty-state'
import { Card } from '@/shared/ui/card'
import { Pagination } from '@/shared/ui/pagination'
import type { Product } from '@/entities/inventory/types'
import { ProductUnit } from '@/entities/inventory/types'
import { Pencil } from 'lucide-react'

const UNIT_LABELS: Record<ProductUnit, string> = {
  [ProductUnit.PIECE]: 'шт.',
  [ProductUnit.KG]: 'кг',
  [ProductUnit.LITER]: 'л',
  [ProductUnit.METER]: 'м',
  [ProductUnit.BOX]: 'кор.',
  [ProductUnit.PALLET]: 'пал.',
}

interface ProductTableProps {
  products?: Product[]
  loading?: boolean
  onEdit?: (product: Product) => void
  onSelect?: (product: Product) => void
  initialSearch?: string
}

const PAGE_SIZE = 25

export function ProductTable({ products = [], loading, onEdit, onSelect, initialSearch = '' }: ProductTableProps) {
  const [search, setSearch] = useState(initialSearch)
  const [page, setPage] = useState(1)

  const { rows: filtered, server } = useListSearch(
    products,
    search,
    (p, q) => [p.name, p.sku, p.barcode].some((text) => text?.toLowerCase().includes(q)),
    { key: inventoryKeys.products, load: inventoryApi.listProducts },
  )

  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  const columns = [
    {
      key: 'name' as const,
      header: 'Товар / артикул',
      render: (row: Product) => (
        <div>
          <p className="font-medium text-neutral-900 dark:text-neutral-100">{row.name}</p>
          <p className="text-xs font-mono-sku text-neutral-400">{row.sku}</p>
          {row.barcode && (
            <p className="text-xs font-mono-sku text-neutral-400">{row.barcode}</p>
          )}
        </div>
      ),
    },
    {
      key: 'unit' as const,
      header: 'Ед.',
      render: (row: Product) => UNIT_LABELS[row.unit],
    },
    {
      key: 'minStockLevel' as const,
      header: 'Мин. остаток',
      render: (row: Product) => (
        <div className="flex items-center gap-1">
          {row.minStockLevel != null && (
            <>
              {/* In real app, compare with actual stock */}
              <span>{row.minStockLevel}</span>
            </>
          )}
          {row.minStockLevel == null && <span className="text-neutral-400">—</span>}
        </div>
      ),
    },
    {
      key: 'isActive' as const,
      header: 'Статус',
      render: (row: Product) => (
        <Badge variant={row.isActive ? 'active' : 'cancelled'}>
          {row.isActive ? 'Активен' : 'Неактивен'}
        </Badge>
      ),
    },
    {
      key: 'id' as const,
      header: '',
      className: 'w-24',
      render: (row: Product) => (
        <div className="flex items-center gap-1">
          {onEdit && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Изменить товар ${row.name}`}
              onClick={(e) => { e.stopPropagation(); onEdit(row) }}
            >
              <Pencil className="h-4 w-4" />
            </Button>
          )}
        </div>
      ),
    },
  ]

  return (
    <Card>
      <div className="px-4 py-3 border-b border-neutral-100 dark:border-neutral-700">
        <SearchInput
          value={search}
          onChange={(v) => { setSearch(v); setPage(1) }}
          placeholder="Поиск по артикулу, названию, штрихкоду..."
          className="max-w-sm"
        />
        <ListSearchNote server={server} />
      </div>
      {loading || (server.isLoading && !filtered.length) ? (
        <TableSkeleton rows={PAGE_SIZE} cols={5} />
      ) : !filtered.length ? (
        <EmptyState title="Товары не найдены" description="Попробуйте изменить параметры поиска" />
      ) : (
        <>
          <Table
            columns={columns}
            data={paginated}
            keyExtractor={(p) => p.id}
            onRowClick={onSelect}
          />
          <div className="border-t border-neutral-100 dark:border-neutral-700">
            <Pagination
              page={page}
              total={filtered.length}
              pageSize={PAGE_SIZE}
              onPageChange={setPage}
            />
          </div>
        </>
      )}
    </Card>
  )
}
