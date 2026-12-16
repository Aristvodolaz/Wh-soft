import { dayBounds, summarizeSkuStock, warehouseDay } from './kpi-stock';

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

describe('warehouse report day', () => {
  it('uses the warehouse date when UTC is still the previous day', () => {
    const instant = new Date('2026-05-31T21:30:00.000Z');
    expect(warehouseDay(instant, 'UTC')).toBe('2026-05-31');
    expect(warehouseDay(instant, 'Europe/Moscow')).toBe('2026-06-01');
    const bounds = dayBounds('2026-06-01', 'Europe/Moscow');
    expect(bounds.start.toISOString()).toBe('2026-05-31T21:00:00.000Z');
    expect(bounds.end.toISOString()).toBe('2026-06-01T21:00:00.000Z');
    expect(instant >= bounds.start && instant < bounds.end).toBe(true);
  });
});
