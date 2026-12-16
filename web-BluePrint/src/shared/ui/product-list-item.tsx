import { Package } from 'lucide-react'
import { cn } from '@/shared/lib/cn'
import { StockLevel } from './stock-level'

export interface ProductSummary {
  id: string
  name: string
  sku: string
  quantity: number
  unit?: string
  threshold?: number
  location?: string
}

interface ProductListItemProps {
  product: ProductSummary
  onSelect?: (product: ProductSummary) => void
  selected?: boolean
  className?: string
}

// A row for dense lists. With onSelect it is a real button, so keyboard and screen readers work.
export function ProductListItem({ product, onSelect, selected, className }: ProductListItemProps) {
  const body = (
    <>
      <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--ds-radius-control)] bg-[var(--ds-color-surface-sunken)] text-[color:var(--ds-color-text-muted)]">
        <Package className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium text-[color:var(--ds-color-text-primary)]">{product.name}</span>
        <span className="block truncate text-xs text-[color:var(--ds-color-text-secondary)]">
          {product.sku}
          {product.location ? ` · ${product.location}` : ''}
        </span>
      </span>
      <StockLevel quantity={product.quantity} unit={product.unit} threshold={product.threshold} className="items-end" />
    </>
  )
  const base = 'flex w-full items-center gap-3 px-3 py-2 text-left'
  if (!onSelect) return <div className={cn(base, className)}>{body}</div>
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onSelect(product)}
      className={cn(
        base,
        'min-h-[var(--ds-density-touch-target-min)] rounded-[var(--ds-radius-control)] hover:bg-[var(--ds-color-interactive-hover)]',
        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-[color:var(--ds-color-focus-ring)]',
        selected && 'bg-[var(--ds-color-selection-background)]',
        className
      )}
    >
      {body}
    </button>
  )
}
