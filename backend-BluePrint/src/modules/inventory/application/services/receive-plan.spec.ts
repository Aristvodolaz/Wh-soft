import { planReceipt } from './receive-plan';

describe('planReceipt', () => {
  it('takes a line in parts up to the expected quantity', () => {
    expect(planReceipt({ expected: 10, actual: 8, receivedSoFar: 0 })).toEqual({
      accepted: 8,
      discrepancy: 2,
    });
    expect(planReceipt({ expected: 10, actual: 2, receivedSoFar: 8 })).toEqual({
      accepted: 2,
      discrepancy: 0,
    });
    expect(() => planReceipt({ expected: 10, actual: 3, receivedSoFar: 8 })).toThrow(/осталось/);
    expect(() => planReceipt({ expected: 10, actual: 10, receivedSoFar: 10 })).toThrow(
      /уже принята/,
    );
    expect(planReceipt({ expected: 10, actual: 12, receivedSoFar: 0 }).accepted).toBe(12);
  });
});
