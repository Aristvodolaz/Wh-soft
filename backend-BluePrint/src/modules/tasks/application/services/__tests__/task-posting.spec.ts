import { AppException } from '../../../../../shared/exceptions/app.exception';
import { planPosting } from '../task-posting';

const ITEM = '6f1c2d3e-0000-4000-8000-000000000001';
const CELL = '6f1c2d3e-0000-4000-8000-000000000002';
const OTHER_CELL = '6f1c2d3e-0000-4000-8000-000000000003';
const PRODUCT = '6f1c2d3e-0000-4000-8000-000000000004';

const base = {
  type: 'RECEIVE',
  productId: PRODUCT,
  fromCellId: null,
  toCellId: CELL,
  quantity: 10,
};

function rejects(fn: () => unknown, message: string) {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(AppException);
    expect((err as Error).message).toContain(message);
    return;
  }
  throw new Error('expected rejection');
}

describe('planPosting', () => {
  it('RECEIVE posts INBOUND of the scanned quantity into the scanned receiving cell', () => {
    expect(planPosting(base, { cellId: CELL, quantity: 4 })).toEqual({
      kind: 'INBOUND',
      productId: PRODUCT,
      cellId: CELL,
      quantity: 4,
    });
  });

  it('RECEIVE refuses a cell other than the task cell, missing scan and over-receipt', () => {
    rejects(() => planPosting(base, { cellId: OTHER_CELL, quantity: 1 }), 'не совпадает');
    rejects(() => planPosting(base, { quantity: 1 }), 'Отсканируйте ячейку');
    rejects(() => planPosting(base, { cellId: CELL }), 'принятое количество');
    rejects(() => planPosting(base, { cellId: CELL, quantity: 11 }), 'больше');
    rejects(
      () => planPosting({ ...base, productId: null }, { cellId: CELL, quantity: 1 }),
      'Отсканируйте товар приёмки',
    );
  });

  it('RECEIVE without a task product takes the scanned product; a different scanned product is refused', () => {
    const task = { ...base, productId: null };
    expect(planPosting(task, { cellId: CELL, quantity: 2, productId: PRODUCT })).toEqual({
      kind: 'INBOUND',
      productId: PRODUCT,
      cellId: CELL,
      quantity: 2,
    });
    rejects(
      () => planPosting(base, { cellId: CELL, quantity: 2, productId: OTHER_CELL }),
      'не совпадает',
    );
  });

  it('PUT_AWAY posts TRANSFER of the scanned item into the destination cell', () => {
    const task = { ...base, type: 'PUT_AWAY', toCellId: CELL };
    expect(planPosting(task, { inventoryItemId: ITEM, cellId: CELL, quantity: 3 })).toEqual({
      kind: 'TRANSFER',
      inventoryItemId: ITEM,
      toCellId: CELL,
      quantity: 3,
    });
  });

  it('PUT_AWAY requires the item and refuses another destination', () => {
    const task = { ...base, type: 'PUT_AWAY', toCellId: CELL };
    rejects(() => planPosting(task, { cellId: CELL, quantity: 1 }), 'Отсканируйте товар');
    rejects(
      () => planPosting(task, { inventoryItemId: ITEM, cellId: OTHER_CELL, quantity: 1 }),
      'не совпадает',
    );
  });

  it('PUT_AWAY takes the item the task names and refuses another one', () => {
    const task = { ...base, type: 'PUT_AWAY', toCellId: null, inventoryItemId: ITEM };
    expect(planPosting(task, { cellId: CELL, quantity: 3 })).toMatchObject({
      kind: 'TRANSFER',
      inventoryItemId: ITEM,
    });
    rejects(
      () => planPosting(task, { inventoryItemId: OTHER_CELL, cellId: CELL, quantity: 3 }),
      'не совпадает',
    );
    rejects(
      () => planPosting(task, { productId: OTHER_CELL, cellId: CELL, quantity: 3 }),
      'не совпадает',
    );
  });

  it('RECEIVE carries lot, serial and expiry; a serial is one unit', () => {
    const goods = { lotNumber: 'L', serialNumber: 'S', expiryDate: '2027-01-31' };
    expect(planPosting(base, { cellId: CELL, quantity: 1, ...goods })).toMatchObject(goods);
    rejects(
      () => planPosting(base, { cellId: CELL, quantity: 2, serialNumber: 'S' }),
      'по одной штуке',
    );
  });

  it('COUNT posts ADJUSTMENT to the counted quantity; zero is a valid count', () => {
    const task = { ...base, type: 'COUNT', toCellId: null };
    expect(planPosting(task, { inventoryItemId: ITEM, quantity: 0, expectedQuantity: 7 })).toEqual({
      kind: 'COUNT',
      inventoryItemId: ITEM,
      countedQuantity: 0,
      expectedQuantity: 7,
    });
    rejects(
      () => planPosting(task, { inventoryItemId: ITEM, expectedQuantity: 7 }),
      'пересчитанное количество',
    );
    rejects(
      () => planPosting(task, { inventoryItemId: ITEM, quantity: -1, expectedQuantity: 7 }),
      'пересчитанное количество',
    );
  });

  it('COUNT needs the stock seen at scan time, so a changed stock refuses the count', () => {
    const task = { ...base, type: 'COUNT', toCellId: null };
    rejects(
      () => planPosting(task, { inventoryItemId: ITEM, quantity: 3 }),
      'остаток на момент скана',
    );
  });

  it('PACK and INSPECT do not change stock', () => {
    expect(planPosting({ ...base, type: 'PACK' }, {})).toEqual({ kind: 'NONE' });
    expect(planPosting({ ...base, type: 'INSPECT' }, {})).toEqual({ kind: 'NONE' });
  });
});
