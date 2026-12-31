'use client'

import { useState, useRef } from 'react'
import { useProducts, useCreateProduct, useUpdateProduct, inventoryKeys } from '@/features/inventory/api/use-inventory'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { ProductSizeForm } from '@/widgets/inventory/product-size-form'
import { ProductTable } from '@/widgets/inventory/product-table'
import { Button, buttonVariants } from '@/shared/ui/button'
import { Modal } from '@/shared/ui/modal'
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
import { Boxes, Plus, Upload, FileText, AlertTriangle, Check } from 'lucide-react'
import type { Product } from '@/entities/inventory/types'
import { ProductUnit } from '@/entities/inventory/types'
import { errorMessage, UNIT_LABEL } from '@/features/micro/lib/format'
import { formatDate } from '@/shared/lib/format'
import { listTotal } from '@/shared/lib/all-pages'
import { retryThrottled } from '@/shared/lib/retry-throttled'
import { useHasRole } from '@/shared/hooks/use-permissions'
import { Role } from '@/entities/auth/types'
import { useQueryClient } from '@tanstack/react-query'
import Papa from 'papaparse'
import toast from 'react-hot-toast'


type CreateForm = z.infer<typeof createSchema>

interface CsvRow {
  sku: string
  name: string
  barcode?: string
  unit?: string
  minStockLevel?: string
  maxStockLevel?: string
  weight?: string
  length?: string
  width?: string
  height?: string
  description?: string
}

export default function ProductsPage() {
  const productsQuery = useProducts()
  // The quick search leads here with the article it found.
  const initialSearch = useSearchParams().get('search') ?? ''
  const { data: products, isLoading } = productsQuery
  const createProduct = useCreateProduct()
  const updateProduct = useUpdateProduct()
  const queryClient = useQueryClient()
  const canEdit = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  // One form for a new product and for the edited one.
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Product | null>(null)
  const [importErrors, setImportErrors] = useState<string[]>([])
  const [importOpen, setImportOpen] = useState(false)
  const [selected, setSelected] = useState<Product | null>(null)
  const [csvRows, setCsvRows] = useState<CsvRow[]>([])
  const [importing, setImporting] = useState(false)
  const [importedRows, setImportedRows] = useState(0)
  const fileRef = useRef<HTMLInputElement>(null)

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

  const onFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    Papa.parse<CsvRow>(file, {
      header: true,
      skipEmptyLines: true,
      complete: (result) => {
        if (result.data.length === 0) {
          toast.error('Файл пустой или неверный формат')
          return
        }
        setImportErrors([])
        setCsvRows(result.data)
      },
      error: () => toast.error('Ошибка чтения CSV файла'),
    })
    // Reset input so same file can be re-selected
    e.target.value = ''
  }

  const onImport = async () => {
    if (csvRows.length === 0) return
    setImporting(true)
    const errors: string[] = []
    for (const [i, row] of csvRows.entries()) {
      setImportedRows(i)
      try {
        const product = importSchema.safeParse({ ...row, unit: row.unit?.trim().toUpperCase() || undefined, barcode: row.barcode?.trim() || undefined })
        if (!product.success) throw new Error(product.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; '))
        await retryThrottled(() => inventoryApi.createProduct(product.data))
      } catch (error) {
        errors.push(`Строка ${i + 2}, ${row.sku || 'без артикула'}: ${errorMessage(error)}`)
      }
    }
    queryClient.invalidateQueries({ queryKey: inventoryKeys.products })
    setImporting(false)
    setImportErrors(errors)
    setCsvRows([])
    const done = csvRows.length - errors.length
    if (errors.length) {
      toast.error(`Импортировано: ${done}, с ошибками: ${errors.length}`)
    } else {
      setImportOpen(false)
      toast.success(`Импортировано товаров: ${done}`)
    }
  }

  const closeImport = () => {
    setImportOpen(false)
    setCsvRows([])
    setImportErrors([])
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
              <Button variant="secondary" onClick={() => setImportOpen(true)}>
                <Upload className="h-4 w-4" />
                Импорт CSV
              </Button>
              <Button onClick={() => openForm(null)}>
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
          onEdit={canEdit ? openForm : undefined}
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
            <Button type="submit" loading={createProduct.isPending || updateProduct.isPending}>
              {editing ? 'Сохранить' : 'Создать'}
            </Button>
          </div>
        </form>
      </Modal>

      {/* CSV Import Modal */}
      <Modal open={importOpen} onClose={closeImport} title="Импорт товаров из CSV" size="lg">
        <div className="p-6 space-y-4">
          <div className="rounded-lg border-2 border-dashed border-neutral-300 p-6 text-center">
            <FileText className="h-10 w-10 text-neutral-400 mx-auto mb-2" />
            <p className="text-sm text-neutral-600 dark:text-neutral-300 mb-3">
              CSV с заголовками: <code className="font-mono-sku text-xs bg-neutral-100 dark:bg-neutral-700 px-1 rounded">sku, name, barcode, unit, minStockLevel, maxStockLevel, weight, length, width, height</code>. Обязательны sku и name, вес в килограммах, размеры в сантиметрах
            </p>
            <Button variant="secondary" size="sm" onClick={() => fileRef.current?.click()}>
              <Upload className="h-4 w-4" /> Выбрать файл
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".csv"
              className="hidden"
              onChange={onFileChange}
            />
          </div>

          {csvRows.length > 0 && (
            <div>
              <div className="flex items-center gap-2 mb-2">
                <Check className="h-4 w-4 text-success-500" />
                <span className="text-sm font-medium text-neutral-700 dark:text-neutral-300">
                  Найдено {csvRows.length} записей
                </span>
              </div>
              <div className="border rounded-lg overflow-auto max-h-48">
                <table className="w-full text-xs">
                  <thead className="bg-neutral-50 dark:bg-neutral-900/40 border-b">
                    <tr>
                      {['sku', 'name', 'barcode', 'unit'].map((h) => (
                        <th key={h} className="px-3 py-2 text-left font-medium text-neutral-600">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100 dark:divide-neutral-700">
                    {csvRows.slice(0, 10).map((row, i) => (
                      <tr key={i} className={!row.sku || !row.name ? 'bg-danger-50 dark:bg-danger-950' : ''}>
                        <td className="px-3 py-1.5 font-mono-sku">{row.sku}</td>
                        <td className="px-3 py-1.5">{row.name}</td>
                        <td className="px-3 py-1.5 font-mono-sku">{row.barcode}</td>
                        <td className="px-3 py-1.5">{row.unit}</td>
                      </tr>
                    ))}
                    {csvRows.length > 10 && (
                      <tr>
                        <td colSpan={4} className="px-3 py-2 text-neutral-400 text-center">
                          ... и ещё {csvRows.length - 10} строк
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {csvRows.some((r) => !r.sku || !r.name) && (
                <p className="text-xs text-danger-600 mt-1 flex items-center gap-1">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Строки без артикула или названия не будут импортированы
                </p>
              )}
            </div>
          )}

          {importErrors.length > 0 && (
            <div role="alert" className="max-h-48 overflow-y-auto rounded-lg border border-danger-500 p-3 text-xs text-danger-700 dark:text-danger-400">
              <p className="mb-1 font-medium">Не импортировано:</p>
              {importErrors.map((text) => <p key={text}>{text}</p>)}
            </div>
          )}

          {importing && (
            <p className="text-sm text-neutral-600 dark:text-neutral-300">
              {`Обработано ${importedRows} из ${csvRows.length}. Не закрывайте страницу: сервер принимает около 100 строк в минуту.`}
            </p>
          )}

          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={closeImport}>
              Отмена
            </Button>
            <Button
              onClick={onImport}
              disabled={csvRows.length === 0}
              loading={importing}
            >
              Импортировать {csvRows.length > 0 ? `(${csvRows.length})` : ''}
            </Button>
          </div>
        </div>
      </Modal>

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
