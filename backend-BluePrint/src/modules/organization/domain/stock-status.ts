export type StockStatus = 'OUT_OF_STOCK' | 'LOW' | 'IN_STOCK';

/**
 * MICRO stock status from available units (quantity minus reserved) and the optional low-stock
 * threshold (products.min_stock_level, 0 = no threshold). LOW means 0 < available <= threshold.
 */
export function stockStatus(available: number, threshold: number): StockStatus {
  if (available <= 0) return 'OUT_OF_STOCK';
  if (threshold > 0 && available <= threshold) return 'LOW';
  return 'IN_STOCK';
}
