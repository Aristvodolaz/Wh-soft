import { stockStatus } from './stock-status';

describe('stockStatus', () => {
  it.each([
    [0, 0, 'OUT_OF_STOCK'],
    [-1, 5, 'OUT_OF_STOCK'],
    [1, 0, 'IN_STOCK'],
    [5, 5, 'LOW'],
    [6, 5, 'IN_STOCK'],
    [1, 5, 'LOW'],
  ])('available %i threshold %i -> %s', (available, threshold, expected) => {
    expect(stockStatus(available, threshold)).toBe(expected);
  });
});
