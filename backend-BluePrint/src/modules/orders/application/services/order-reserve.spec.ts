import { AppException } from '../../../../shared/exceptions/app.exception';
import {
  assertConfirmAllowed,
  availableQuantity,
  planLineReserve,
  releaseQuantity,
} from './order-reserve';

describe('order reserve', () => {
  it('checks available = quantity - reserved', () => {
    expect(availableQuantity(10, 4)).toBe(6);
    expect(availableQuantity(10, 0)).toBe(10);
  });

  it('fills FEFO from the earliest expiry and FIFO from the oldest receipt', () => {
    const lots = [
      {
        id: 'b',
        quantity: 5,
        reservedQuantity: 0,
        createdAt: '2026-02-01',
        expiryDate: '2026-12-01',
      },
      {
        id: 'a',
        quantity: 5,
        reservedQuantity: 0,
        createdAt: '2026-01-01',
        expiryDate: '2026-06-01',
      },
    ];
    expect(planLineReserve(lots, 1, 'FEFO', 'reject').allocations[0].inventoryItemId).toBe('a');
    expect(planLineReserve(lots, 1, 'FIFO', 'reject').allocations[0].inventoryItemId).toBe('a');
  });

  it('rejects a second claim on the same free quantity and allows a partial reserve', () => {
    const lots = [
      { id: 'a', quantity: 10, reservedQuantity: 6, createdAt: '2026-01-01', expiryDate: null },
    ];
    expect(availableQuantity(10, 6)).toBe(4);
    expect(() => planLineReserve(lots, 6, 'FIFO', 'reject')).toThrow(/Insufficient/);
    expect(planLineReserve(lots, 6, 'FIFO', 'partial')).toEqual({
      allocations: [{ inventoryItemId: 'a', quantity: 4 }],
      reserved: 4,
      short: 2,
    });
  });

  it('releases a reserve once', () => {
    expect(releaseQuantity(false, 4)).toBe(4);
    expect(releaseQuantity(true, 4)).toBe(0);
  });

  it('blocks confirm of an empty or incomplete order', () => {
    expect(() => assertConfirmAllowed({ type: 'OUTBOUND', lines: [] })).toThrow(/Empty order/);
    expect(() =>
      assertConfirmAllowed({
        type: 'OUTBOUND',
        lines: [{ requestedQuantity: 5, allocatedQuantity: 2 }],
      }),
    ).toThrow(/Incomplete/);
    expect(() =>
      assertConfirmAllowed({
        type: 'OUTBOUND',
        lines: [{ requestedQuantity: 5, allocatedQuantity: 5 }],
      }),
    ).not.toThrow();
    expect(() => assertConfirmAllowed({ type: 'OUTBOUND', lines: [] })).toThrow(AppException);
  });
});
