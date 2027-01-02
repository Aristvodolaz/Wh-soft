'use client'

import { useState } from 'react'
import { useProducts, useCreateProduct, useUpdateProduct, inventoryKeys } from '@/features/inventory/api/use-inventory'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { ProductSizeForm } from '@/widgets/inventory/product-size-form'
import { ProductTable } from '@/widgets/inventory/product-table'
import { Button, buttonVariants } from '@/shared/ui/button'
import { Modal } from '@/shared/ui/modal'
import { CsvImportModal, type CsvRow } from '@/shared/ui/csv-import-modal'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { QueryError } from '@/shared/ui/query-error'
import { Drawer } from '@/shared/ui/drawer'
import { Badge } from '@/shared/ui/badge'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { createSchema, importSchema } from './form-schema'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Boxes, Plus, Upload } from 'lucide-react'
import type { Product } from '@/entities/inventory/types'
import { ProductUnit } from '@/entities/inventory/types'
import { UNIT_LABEL } from '@/features/micro/lib/format'
import { formatDate } from '@/shared/lib/format'
import { listTotal } from '@/shared/lib/all-pages'
import { parseRow } from '@/shared/lib/parse-row'
import { useWriteBlock } from '@/shared/lib/write-block'
import { useHasRole } from '@/shared/hooks/use-permissions'
import { Role } from '@/entities/auth/types'
import { useQueryClient } from '@tanstack/react-query'

type CreateForm = z.infer<typeof createSchema>

const importProduct = (row: CsvRow) =>
  inventoryApi.createProduct(
    parseRow(importSchema, { ...row, unit: row.unit?.trim().toUpperCase() || undefined, barcode: row.barcode?.trim() || undefined }),
  )

export default function ProductsPage() {
  const productsQuery = useProducts()
  // The quick search leads here with the article it found.
  const initialSearch = useSearchParams().get('search') ?? ''
  const { data: products, isLoading } = productsQuery
  const createProduct = useCreateProduct()
  const updateProduct = useUpdateProduct()
  const queryClient = useQueryClient()
  const blocked = useWriteBlock()
  const canEdit = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  // One form for a new product and for the edited one.
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Product | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [selected, setSelected] = useState<Product | null>(null)

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<z.input<typeof createSchema>, unknown, CreateForm>({ resolver: zodResolver(createSchema) })

  const openForm = (product: Product | null) => {
    setEditing(product)
    reset(
      product
        ? {
            sku: product.sku,
            name: product.name,
            barcode: product.barcode ?? '',
            unit: product.unit,
            minStockLevel: product.minStockLevel ?? '',
            maxStockLevel: product.maxStockLevel ?? '',
            weight: product.weight ?? '',
          }
        : { sku: '', name: '', barcode: '', unit: ProductUnit.PIECE, minStockLevel: '', maxStockLevel: '', weight: '' },
    )
    setFormOpen(true)
  }

  const onSubmit = (data: CreateForm) => {
    // An empty barcode is «no barcode»: two products with '' would collide.
    const dto = { ...data, barcode: data.barcode?.trim() || undefined }
    if (editing) {
      // An emptied field is cleared, not left as it was.
      const cleared = { barcode: null, weight: null, maxStockLevel: null, minStockLevel: 0 }
      const filled = Object.fromEntries(Object.entries(dto).filter(([, value]) => value !== undefined))
      updateProduct.mutate({ id: editing.id, ...cleared, ...filled }, { onSuccess: () => setFormOpen(false) })
    } else {
      createProduct.mutate(dto, {
        onSuccess: (created) => {
          setFormOpen(false)
          // The size is typed in the card of the new product.
          setSelected(created)
        },
      })
    }
  }

  return (
    <div className="p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">Товары</h1>
          <p className="text-sm text-neutral-500 mt-0.5">
            {!productsQuery.isLoadingError && `В каталоге: ${listTotal(products?.length ?? 0)}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/inventory" className={buttonVariants({ variant: 'secondary' })}>
            <Boxes className="h-4 w-4" />
            Остатки
          </Link>
          {canEdit && (
            <>
              <Button write variant="secondary" onClick={() => setImportOpen(true)}>
                <Upload className="h-4 w-4" />
                Импорт CSV
              </Button>
              <Button write onClick={() => openForm(null)}>
                <Plus className="h-4 w-4" />
                Добавить товар
              </Button>
            </>
          )}
        </div>
      </div>

      {productsQuery.isLoadingError ? (
        <QueryError query={productsQuery} />
      ) : (
        <ProductTable
          key={initialSearch}
          initialSearch={initialSearch}
          products={products}
          loading={isLoading}
          onSelect={setSelected}
          onEdit={canEdit && !blocked ? openForm : undefined}
        />
      )}

      {/* Create Modal */}
      <Modal open={formOpen} onClose={() => setFormOpen(false)} title={editing ? 'Изменить товар' : 'Новый товар'} size="lg">
        <form onSubmit={handleSubmit(onSubmit)} className="p-6 space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Артикул"
              placeholder="MILK-001"
              error={errors.sku?.message}
              required
              {...register('sku')}
            />
            <Select label="Единица измерения" {...register('unit')}>
              {Object.values(ProductUnit).map((u) => (
                <option key={u} value={u}>{UNIT_LABEL[u]}</option>
              ))}
            </Select>
          </div>
          <Input
            label="Название"
            placeholder="Молоко 3.2% 1л"
            error={errors.name?.message}
            required
            {...register('name')}
          />
          <Input label="Штрихкод" placeholder="4607100931867" {...register('barcode')} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Input label="Мин. остаток" type="number" error={errors.minStockLevel?.message} {...register('minStockLevel')} />
            <Input label="Макс. остаток" type="number" error={errors.maxStockLevel?.message} {...register('maxStockLevel')} />
            <Input label="Вес (кг)" type="number" step="0.001" error={errors.weight?.message} {...register('weight')} />
          </div>
          <div className="flex justify-end gap-3 pt-2">
            <Button variant="secondary" type="button" onClick={() => setFormOpen(false)}>
              Отмена
            </Button>
            <Button write type="submit" loading={createProduct.isPending || updateProduct.isPending}>
              {editing ? 'Сохранить' : 'Создать'}
            </Button>
          </div>
        </form>
      </Modal>

      {importOpen && (
        <CsvImportModal
          title="Импорт товаров из CSV"
          headers={['sku', 'name', 'barcode', 'unit', 'minStockLevel', 'maxStockLevel', 'weight', 'length', 'width', 'height', 'thisSideUp']}
          hint="Обязательны sku и name, вес в килограммах, размеры в сантиметрах. thisSideUp: «да», если товар нельзя класть на бок. Товары, которые уже есть, не изменятся"
          preview={['sku', 'name', 'barcode', 'unit']}
          required={['sku', 'name']}
          importRow={async (row) => importProduct(row)}
          onImported={() => queryClient.invalidateQueries({ queryKey: inventoryKeys.products })}
          onClose={() => setImportOpen(false)}
        />
      )}

      {/* Product Detail Drawer */}
      <Drawer
        open={!!selected}
        onClose={() => setSelected(null)}
        title={selected?.name ?? ''}
      >
        {selected && (
          <div className="p-6 space-y-4">
            <div className="space-y-1">
              <p className="text-xs text-neutral-400">Артикул</p>
              <p className="font-mono-sku font-medium">{selected.sku}</p>
            </div>
            {selected.barcode && (
              <div className="space-y-1">
                <p className="text-xs text-neutral-400">Штрихкод</p>
                <p className="font-mono-sku">{selected.barcode}</p>
              </div>
            )}
            <div className="grid grid-cols-2 gap-4">
              <div>
                <p className="text-xs text-neutral-400">Единица</p>
                <p className="text-sm font-medium">{UNIT_LABEL[selected.unit]}</p>
              </div>
              {selected.weight != null && (
                <div>
                  <p className="text-xs text-neutral-400">Вес</p>
                  <p className="text-sm font-medium">{selected.weight} кг</p>
                </div>
              )}
            </div>
            {(selected.minStockLevel != null || selected.maxStockLevel != null) && (
              <div className="grid grid-cols-2 gap-4">
                {selected.minStockLevel != null && (
                  <div>
                    <p className="text-xs text-neutral-400">Мин. остаток</p>
                    <p className="text-sm font-medium">{selected.minStockLevel}</p>
                  </div>
                )}
                {selected.maxStockLevel != null && (
                  <div>
                    <p className="text-xs text-neutral-400">Макс. остаток</p>
                    <p className="text-sm font-medium">{selected.maxStockLevel}</p>
                  </div>
                )}
              </div>
            )}
            <div className="space-y-1">
              <p className="text-xs text-neutral-400">Статус</p>
              <Badge variant={selected.isActive ? 'active' : 'cancelled'}>
                {selected.isActive ? 'Активен' : 'Неактивен'}
              </Badge>
            </div>
            <div className="space-y-1">
              <p className="text-xs text-neutral-400">Создан</p>
              <p className="text-sm">{formatDate(selected.createdAt)}</p>
            </div>
            {canEdit && <ProductSizeForm key={selected.id} product={selected} onSaved={setSelected} />}
          </div>
        )}
      </Drawer>
    </div>
  )
}
