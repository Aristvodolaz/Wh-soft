import { planReceipt } from './receive-plan';

describe('planReceipt', () => {
  it('stores 8 against an expected 10 and ignores a repeat', () => {
    expect(planReceipt({ expected: 10, actual: 8, receivedSoFar: 0 })).toEqual({
      accepted: 8,
      discrepancy: 2,
    });
    expect(planReceipt({ expected: 10, actual: 8, receivedSoFar: 8 })).toEqual({
      accepted: 0,
      discrepancy: 2,
    });
  });
});
