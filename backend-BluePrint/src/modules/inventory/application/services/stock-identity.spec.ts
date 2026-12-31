import { AppException } from '../../../../shared/exceptions/app.exception';
import { assertMoveShape, sameStock, stockKey } from './stock-identity';

const base = {
  tenantId: 'tenant-a',
  warehouseId: 'wh-1',
  cellId: 'cell-1',
  productId: 'sku-1',
  lotNumber: null as string | null,
  serialNumber: null as string | null,
  expiryDate: null as string | null,
};

describe('stock identity', () => {
  it('merges only when lot, serial and expiry are the same, including nulls', () => {
    expect(sameStock(base, { ...base })).toBe(true);
    expect(sameStock(base, { ...base, lotNumber: 'L1' })).toBe(false);
    expect(
      sameStock(
        { ...base, lotNumber: 'L1' },
        { ...base, lotNumber: 'L1', expiryDate: '2026-01-01' },
      ),
    ).toBe(false);
    expect(sameStock({ ...base, serialNumber: 'S1' }, { ...base, serialNumber: 'S2' })).toBe(false);
    expect(stockKey({ ...base, serialNumber: 'S1' })).not.toBe(stockKey(base));
  });

  it('rejects a transfer into the same cell and an adjustment', () => {
    expect(() =>
      assertMoveShape({ type: 'TRANSFER', quantity: 1, fromCellId: 'c1', toCellId: 'c1' }),
    ).toThrow(AppException);
    expect(() => assertMoveShape({ type: 'ADJUSTMENT', quantity: 1, toCellId: 'c1' })).toThrow(
      /ADJUSTMENT/,
    );
    expect(() =>
      assertMoveShape({ type: 'TRANSFER', quantity: 2, fromCellId: 'c1', toCellId: 'c2' }),
    ).not.toThrow();
  });
});
