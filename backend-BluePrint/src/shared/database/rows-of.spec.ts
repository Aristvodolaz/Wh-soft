import { rowsOf } from './rows-of';

describe('rowsOf', () => {
  it('unwraps the UPDATE/DELETE shape, including zero matched rows', () => {
    expect(rowsOf([[{ id: 1 }], 1])).toEqual([{ id: 1 }]);
    expect(rowsOf([[], 0])).toEqual([]);
  });

  it('keeps plain rows and turns a non-array into no rows', () => {
    expect(rowsOf([{ id: 1 }, { id: 2 }])).toEqual([{ id: 1 }, { id: 2 }]);
    expect(rowsOf([])).toEqual([]);
    expect(rowsOf(undefined)).toEqual([]);
  });
});
