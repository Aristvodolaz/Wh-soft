import { cellSize, fitsCell, productSize, sizeRefusal } from '../cell-fit';

const cell = (length: number, width: number, height: number) => ({ length, width, height });
const box = (length: number, width: number, height: number, thisSideUp = false) =>
  productSize({ dimensions: { length, width, height }, thisSideUp })!;

describe('cell fit', () => {
  it('refuses a long unit whose volume would fit', () => {
    expect(sizeRefusal(box(200, 30, 30), cell(50, 50, 50), 'A-01')).toBe(
      'Товар 200×30×30 см не помещается в ячейку A-01: 50×50×50 см',
    );
    expect(sizeRefusal(box(50, 50, 50), cell(50, 50, 50), 'A-01')).toBeNull();
    expect(sizeRefusal(box(50.1, 50, 50), cell(50, 50, 50), 'A-01')).toContain('50,1×50×50');
  });

  it('turns the unit any way, except one that must stand upright', () => {
    const low = cell(120, 40, 30);
    expect(fitsCell(box(30, 40, 110), low)).toBe(true);
    expect(fitsCell(box(30, 40, 110, true), low)).toBe(false);
    expect(fitsCell(box(40, 110, 30, true), low)).toBe(true);
    expect(sizeRefusal(box(30, 40, 110, true), low, 'A-01')).toMatch(/Класть его на бок нельзя$/);
  });

  it('says nothing when any size is missing or is not a number', () => {
    for (const attributes of [
      null,
      {},
      { dimensions: null },
      { dimensions: { length: 200, width: 30 } },
      { dimensions: { length: 'long', width: 30, height: -5 } },
    ]) {
      expect(productSize(attributes)).toBeNull();
    }
    expect(productSize({ dimensions: { length: '20', width: 3.5, height: 4 } })).toMatchObject({
      length: 20,
      width: 3.5,
    });
    expect(cellSize({ length_cm: '50.0', width_cm: null, height_cm: '50.0' })).toBeNull();
    expect(sizeRefusal(null, cell(1, 1, 1), 'A')).toBeNull();
    expect(sizeRefusal(box(9, 9, 9), null, 'A')).toBeNull();
  });
});
