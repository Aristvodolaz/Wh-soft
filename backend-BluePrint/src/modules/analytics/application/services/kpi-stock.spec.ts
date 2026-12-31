import { summarizeSkuStock } from './kpi-stock';

describe('SKU stock formula', () => {
  it('counts one SKU across two cells by the summed quantity', () => {
    const summary = summarizeSkuStock([
      { productId: 'sku-1', quantity: 3, minStock: 10 },
      { productId: 'sku-1', quantity: 2, minStock: 10 },
      { productId: 'sku-2', quantity: 0, minStock: 1 },
    ]);
    expect(summary).toEqual({ totalSkus: 2, totalUnits: 5, lowStockCount: 1, outOfStockCount: 1 });
  });
});
