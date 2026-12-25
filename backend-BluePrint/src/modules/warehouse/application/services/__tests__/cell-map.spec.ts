import { CellMapRow, CellMapService, toCellMapItem } from '../cell-map.service';

const row = (over: Partial<CellMapRow> = {}): CellMapRow => ({
  cell_id: 'c1',
  cell_code: 'A-01-01',
  zone_id: 'z1',
  zone_code: 'A',
  is_active: true,
  item_count: 0,
  total_quantity: 0,
  product_count: 0,
  aisle: null,
  bay: null,
  level: null,
  position: null,
  max_weight: null,
  max_volume: null,
  stock_weight: null,
  stock_volume: null,
  ...over,
});

describe('toCellMapItem', () => {
  it('marks a cell with no stock as empty and a cell with stock as occupied, with text labels', () => {
    expect(toCellMapItem(row())).toMatchObject({
      status: 'EMPTY',
      statusLabel: 'Свободна',
      totalQuantity: 0,
    });
    expect(
      toCellMapItem(row({ item_count: '2', total_quantity: '14', product_count: '2' })),
    ).toMatchObject({
      status: 'OCCUPIED',
      statusLabel: 'Занята',
      itemCount: 2,
      productCount: 2,
      totalQuantity: 14,
    });
  });

  it('keeps an inactive cell inactive even when it still holds stock', () => {
    expect(toCellMapItem(row({ is_active: false, total_quantity: '5' })).status).toBe('INACTIVE');
  });

  it('fills by the tighter limit and says nothing when a limit or a measurement is missing', () => {
    const fill = (over: Partial<CellMapRow>) =>
      toCellMapItem(row({ total_quantity: '4', ...over })).fillPct;
    expect(toCellMapItem(row()).fillPct).toBe(0);
    expect(
      fill({ max_weight: '100', stock_weight: '30', max_volume: '2.000', stock_volume: '1.5' }),
    ).toBe(75);
    expect(fill({ max_weight: '100', stock_weight: '30' })).toBe(30);
    expect(fill({ stock_weight: '30' })).toBeNull();
    expect(fill({ max_weight: '100', stock_weight: '30', max_volume: '2' })).toBeNull();
  });

  it('converts Postgres numeric strings to numbers', () => {
    const item = toCellMapItem(
      row({ item_count: '3', total_quantity: '7.50', product_count: '1' }),
    );
    expect(item.itemCount).toBe(3);
    expect(item.totalQuantity).toBe(7.5);
  });
});

describe('CellMapService.cellMap', () => {
  it('queries only the tenant and warehouse given, and maps every row', async () => {
    const query = jest.fn(async () => [
      row(),
      row({ cell_id: 'c2', cell_code: 'A-01-02', total_quantity: '3' }),
    ]);
    const service = new CellMapService({ query } as never);

    const items = await service.cellMap('t1', 'w1');

    expect(query).toHaveBeenCalledTimes(1);
    const [sql, params] = query.mock.calls[0] as unknown as [string, unknown[]];
    expect(sql).toContain('c.tenant_id = $1 AND c.warehouse_id = $2');
    expect(params).toEqual(['t1', 'w1']);
    expect(items.map((i) => i.status)).toEqual(['EMPTY', 'OCCUPIED']);
  });
});
