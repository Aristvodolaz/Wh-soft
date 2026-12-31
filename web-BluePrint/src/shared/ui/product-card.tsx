import { Package } from 'lucide-react'
import { cn } from '@/shared/lib/cn'
import { Skeleton } from './skeleton'
import { StockLevel } from './stock-level'
import type { ProductSummary } from './product-list-item'

interface ProductCardProps {
  product?: ProductSummary
  loading?: boolean
  onSelect?: (product: ProductSummary) => void
  /** Action area (for example a Button) shown under the stock level. */
  actions?: React.ReactNode
  className?: string
}

export function ProductCard({ product, loading, onSelect, actions, className }: ProductCardProps) {
  const shell = cn(
    'flex flex-col gap-3 rounded-[var(--ds-component-card-radius)] border border-[color:var(--ds-color-border-default)]',
    'bg-[var(--ds-color-surface-default)] p-[var(--ds-component-card-padding)] shadow-[var(--ds-component-card-shadow)]',
    className
  )
  if (loading || !product) {
    return (
      <div className={shell} aria-busy="true" aria-label="Загрузка товара">
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-4 w-3/4" />
        <Skeleton className="h-3 w-1/2" />
      </div>
    )
  }
  return (
    <article className={shell} aria-label={product.name}>
      <div aria-hidden="true" className="flex h-24 items-center justify-center rounded-[var(--ds-radius-control)] bg-[var(--ds-color-surface-sunken)] text-[color:var(--ds-color-text-muted)]">
        <Package className="h-10 w-10" />
      </div>
      <div className="min-w-0">
        <h3 className="truncate text-base font-semibold text-[color:var(--ds-color-text-primary)]">{product.name}</h3>
        <p className="truncate text-xs text-[color:var(--ds-color-text-secondary)]">
          {product.sku}
          {product.location ? ` · ${product.location}` : ''}
        </p>
      </div>
      <StockLevel quantity={product.quantity} unit={product.unit} threshold={product.threshold} />
      {(actions || onSelect) && (
        <div className="mt-auto flex flex-wrap gap-2">
          {actions}
          {onSelect && (
            <button
              type="button"
              onClick={() => onSelect(product)}
              className="rounded-[var(--ds-radius-control)] px-2 py-1 text-sm font-medium text-[color:var(--ds-color-text-link)] underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[color:var(--ds-color-focus-ring)]"
            >
              Открыть
            </button>
          )}
        </div>
      )}
    </article>
  )
}
