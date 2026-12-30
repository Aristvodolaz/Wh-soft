/** One SKU is the sum of its quantities in every cell. Units are pieces. */
export interface StockRow {
  productId: string;
  quantity: number;
  minStock: number;
}

export interface SkuSummary {
  totalSkus: number;
  totalUnits: number;
  lowStockCount: number;
  outOfStockCount: number;
}

export function summarizeSkuStock(rows: StockRow[]): SkuSummary {
  const byProduct = new Map<string, { quantity: number; minStock: number }>();
  for (const row of rows) {
    const current = byProduct.get(row.productId) ?? { quantity: 0, minStock: row.minStock };
    current.quantity += row.quantity;
    current.minStock = Math.max(current.minStock, row.minStock);
    byProduct.set(row.productId, current);
  }
  let lowStockCount = 0;
  let outOfStockCount = 0;
  let totalUnits = 0;
  for (const item of byProduct.values()) {
    totalUnits += item.quantity;
    if (item.quantity === 0) outOfStockCount += 1;
    else if (item.minStock > 0 && item.quantity <= item.minStock) lowStockCount += 1;
  }
  return { totalSkus: byProduct.size, totalUnits, lowStockCount, outOfStockCount };
}
