import { StockStatus } from './stock-status'

interface LowStockIndicatorProps {
  quantity: number
  /** At or below this quantity the item is low. */
  threshold: number
}

// Renders nothing when stock is healthy, so lists show attention only where it is needed.
export function LowStockIndicator({ quantity, threshold }: LowStockIndicatorProps) {
  if (quantity <= 0) return <StockStatus state="out" />
  if (quantity <= threshold) return <StockStatus state="low" />
  return null
}
