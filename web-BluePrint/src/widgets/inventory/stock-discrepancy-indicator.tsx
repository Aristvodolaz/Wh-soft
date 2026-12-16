import { StockStatus } from './stock-status'

interface StockDiscrepancyIndicatorProps {
  expected: number
  counted: number
}

// Shows the signed difference between system and counted quantity, as text.
export function StockDiscrepancyIndicator({ expected, counted }: StockDiscrepancyIndicatorProps) {
  const diff = counted - expected
  if (diff === 0) return <StockStatus state="available" label="Без расхождений" />
  const sign = diff > 0 ? '+' : '−'
  return <StockStatus state="discrepancy" label={`Расхождение ${sign}${Math.abs(diff)}`} />
}
