import { AppException } from '../../../../shared/exceptions/app.exception';
import { nextAdjustmentQuantity } from './stock-adjust';

describe('nextAdjustmentQuantity', () => {
  it('sets 10 to 8 and 10 to 12', () => {
    expect(nextAdjustmentQuantity(10, 0, { expectedQuantity: 10, actualQuantity: 8 })).toBe(8);
    expect(nextAdjustmentQuantity(10, 0, { expectedQuantity: 10, delta: 2 })).toBe(12);
  });

  it('rejects a stale expected quantity and a drop below reserve', () => {
    expect(() => nextAdjustmentQuantity(9, 0, { expectedQuantity: 10, actualQuantity: 8 })).toThrow(
      AppException,
    );
    expect(() =>
      nextAdjustmentQuantity(10, 6, { expectedQuantity: 10, actualQuantity: 5 }),
    ).toThrow(/reserved/);
  });
});
