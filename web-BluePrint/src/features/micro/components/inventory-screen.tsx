'use client'

import Link from 'next/link'
import { useState } from 'react'
import { FileSpreadsheet, PackagePlus } from 'lucide-react'
import { Button, Card, CardContent, CardHeader, EmptyState, ErrorState, ProductListItem, QueryError, SearchInput, Skeleton, StockLevel } from '@/shared/ui'
import { useWriteBlock } from '@/shared/lib/write-block'
import { useHistory, useProducts } from '../api/use-micro'
import type { MicroProduct } from '../api/micro-api'
import { formatDateTime, operationLabel, signedQuantity, STATUS_LABEL, UNIT_LABEL } from '../lib/format'
import { exportProductsXlsx } from '../lib/export-xlsx'
import { linkButtonClass, linkButtonSecondaryClass, PageHeader } from './page-header'

function Details({ product }: { product: MicroProduct }) {
  const readOnly = !!useWriteBlock()
  const history = useHistory(product.id)
  const recent = history.data?.pages[0]?.items.slice(0, 5) ?? []
  const unit = UNIT_LABEL[product.unit] ?? product.unit
  return (
    <Card>
      <CardHeader>
        <h2 className="text-base font-semibold">{product.name}</h2>
        <p className="text-xs text-[color:var(--ds-color-text-secondary)]">Артикул {product.sku}</p>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-sm">
        <StockLevel quantity={product.available} unit={unit} threshold={product.lowStockThreshold} />
        <dl className="grid grid-cols-2 gap-2">
          <dt className="text-[color:var(--ds-color-text-secondary)]">Остаток</dt>
          <dd className="tabular-nums">{product.quantity} {unit}</dd>
          <dt className="text-[color:var(--ds-color-text-secondary)]">Зарезервировано</dt>
          <dd className="tabular-nums">{product.reserved} {unit}</dd>
          <dt className="text-[color:var(--ds-color-text-secondary)]">Порог «мало»</dt>
          <dd>{product.lowStockThreshold > 0 ? `${product.lowStockThreshold} ${unit}` : 'не задан'}</dd>
          <dt className="text-[color:var(--ds-color-text-secondary)]">Штрихкод</dt>
          <dd>{product.barcode ?? '—'}</dd>
          <dt className="text-[color:var(--ds-color-text-secondary)]">Статус</dt>
          <dd>{STATUS_LABEL[product.status]}</dd>
        </dl>
        {!readOnly && <div className="flex gap-2">
          <Link href={`/micro/operations?type=receive&productId=${product.id}`} className={linkButtonClass}>Приход</Link>
          <Link href={`/micro/operations?type=issue&productId=${product.id}`} className={linkButtonSecondaryClass}>Расход</Link>
        </div>}
        <h3 className="mt-2 font-medium">Последние операции</h3>
        {history.isLoading ? (
          <Skeleton className="h-12 w-full" />
        ) : history.isLoadingError ? (
          <QueryError query={history} className="py-4" />
        ) : recent.length === 0 ? (
          <p className="text-[color:var(--ds-color-text-secondary)]">Операций нет</p>
        ) : (
          <ul className="divide-y divide-[color:var(--ds-color-border-default)]">
            {recent.map((m) => (
              <li key={m.id} className="flex justify-between py-1.5">
                <span>{operationLabel(m)} · {formatDateTime(m.createdAt)}</span>
                <span className="tabular-nums font-semibold">{signedQuantity(m)}</span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

export function InventoryScreen() {
  const readOnly = !!useWriteBlock()
  const [search, setSearch] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const { data, isLoading, isError, refetch } = useProducts(search)
  const selected = data?.items.find((p) => p.id === selectedId) ?? null
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)

  const exportAll = async () => {
    setExporting(true)
    setExportError(null)
    try {
      await exportProductsXlsx()
    } catch {
      setExportError('Не удалось выгрузить файл. Попробуйте ещё раз.')
    } finally {
      setExporting(false)
    }
  }

  return (
    <>
      <PageHeader
        title="Товары"
        description="Остатки и статус по каждому товару"
        actions={
          <>
            <button type="button" onClick={exportAll} disabled={exporting} className={linkButtonSecondaryClass}>
              <FileSpreadsheet aria-hidden="true" className="h-4 w-4" /> {exporting ? 'Выгрузка…' : 'Выгрузить XLSX'}
            </button>
            {!readOnly && <Link href="/micro/inventory/new" className={linkButtonClass}>
              <PackagePlus aria-hidden="true" className="h-4 w-4" /> Создать товар
            </Link>}
          </>
        }
      />
      {exportError && <p role="alert" className="mb-3 text-sm text-[color:var(--ds-color-text-danger,#B91C1C)]">{exportError}</p>}
      <SearchInput value={search} onChange={setSearch} placeholder="Поиск по названию, артикулу или штрихкоду" className="mb-4 max-w-md" />
      {isError ? (
        <ErrorState action={<Button variant="secondary" onClick={() => refetch()}>Повторить</Button>} />
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)]">
          <Card>
            {isLoading ? (
              <Skeleton className="m-4 h-32" />
            ) : data && data.items.length > 0 ? (
              <ul>
                {data.items.map((p) => (
                  <li key={p.id}>
                    <ProductListItem
                      product={{ id: p.id, name: p.name, sku: p.sku, quantity: p.available, unit: UNIT_LABEL[p.unit] ?? p.unit, threshold: p.lowStockThreshold }}
                      selected={p.id === selectedId}
                      onSelect={() => setSelectedId(p.id)}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState
                title={search ? 'Ничего не найдено' : 'Товаров пока нет'}
                description={search ? 'Измените запрос поиска.' : 'Создайте первый товар с начальным остатком.'}
              />
            )}
          </Card>
          {selected ? <Details product={selected} /> : null}
        </div>
      )}
    </>
  )
}
