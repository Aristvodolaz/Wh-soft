'use client'

import { useState } from 'react'
import { useProductSearch } from '@/features/inventory/api/use-inventory'
import type { Product } from '@/entities/inventory/types'
import { QueryError, SearchInput } from '@/shared/ui'

interface ProductPickerProps {
  value: string
  onChange: (productId: string, product?: Product) => void
  error?: string
}

export function ProductPicker({ value, onChange, error }: ProductPickerProps) {
  const [search, setSearch] = useState('')
  const query = useProductSearch(search.trim())
  const found = query.data?.items ?? []

  const onSearch = (text: string) => {
    setSearch(text)
    if (text.trim() !== search.trim()) onChange('') // the chosen product may leave the list, and nobody would see what is being added
  }

  return (
    <fieldset className="space-y-2" aria-describedby={error ? 'product-picker-error' : undefined}>
      <legend className="mb-1.5 text-sm font-medium text-neutral-700 dark:text-neutral-200">
        Товар<span className="ml-1 text-[color:var(--ds-color-status-danger-text)]">*</span>
      </legend>
      <SearchInput value={search} onChange={onSearch} placeholder="Название, артикул или штрихкод" aria-label="Поиск товара" />
      <div className="h-56 overflow-y-auto scrollbar-thin rounded-md border border-neutral-300 dark:border-neutral-600">
        {query.isLoadingError ? (
          <QueryError query={query} title="Не удалось загрузить товары" className="py-4" />
        ) : (
          found.map((p) => (
            <label
              key={p.id}
              className="flex cursor-pointer items-start gap-3 px-3 py-2 text-sm hover:bg-neutral-50 has-[:checked]:bg-primary-50 dark:hover:bg-neutral-700 dark:has-[:checked]:bg-primary-900"
            >
              <input type="radio" name="product" className="mt-1" checked={value === p.id} onChange={() => onChange(p.id, p)} />
              <span className="min-w-0">
                <span className="block break-words text-neutral-900 dark:text-neutral-100">{p.name}</span>
                <span className="block break-words font-mono-sku text-xs text-neutral-500 dark:text-neutral-400">{p.sku}</span>
              </span>
            </label>
          ))
        )}
      </div>
      <p role="status" className="text-xs text-neutral-500 dark:text-neutral-400">
        {query.isFetching
          ? 'Ищем…'
          : query.data?.nextCursor
            ? `Показаны первые ${found.length}. Уточните поиск, если нужного товара нет`
            : query.data && (found.length ? `Найдено: ${found.length}` : 'Ничего не найдено')}
      </p>
      {error && <p id="product-picker-error" role="alert" className="text-xs text-danger-600 dark:text-danger-400">{error}</p>}
    </fieldset>
  )
}
