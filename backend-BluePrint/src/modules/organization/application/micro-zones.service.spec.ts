import { MicroZonesService, planCells } from './micro-zones.service';

const organization = { assertCapability: jest.fn() };

function service(rows: { zone?: object; last?: number }) {
  const query = jest.fn(async (sql: string) => {
    if (sql.includes('FROM zones')) return rows.zone ? [rows.zone] : [];
    if (sql.includes('MAX(aisle::int)')) return [{ last: rows.last ?? 0 }];
    return [];
  });
  const dataSource = { transaction: (work: (m: unknown) => unknown) => work({ query }) };
  return { query, zones: new MicroZonesService(dataSource as never, organization as never) };
}

describe('micro zone racks', () => {
  it('numbers cells rack-level-place', () => {
    const cells = planCells(1, 2, 3, 4);
    expect(cells).toHaveLength(24);
    expect(cells[0].code).toBe('01-01-01');
    expect(cells[23].code).toBe('02-03-04');
    expect(new Set(cells.map((c) => c.code)).size).toBe(24);
  });

  it('continues after the existing racks, scoped to the tenant', async () => {
    const { zones, query } = service({ zone: { id: 'z', warehouse_id: 'w' }, last: 2 });
    await expect(zones.addRacks('tenant', 'z', 1, 2, 2)).resolves.toEqual({
      created: 4,
      firstCode: '03-01-01',
      lastCode: '03-02-02',
    });
    expect(query).toHaveBeenNthCalledWith(1, expect.stringContaining('FOR UPDATE'), [
      'z',
      'tenant',
      expect.any(String),
    ]);
  });

  it('writes nothing for a foreign zone', async () => {
    const { zones, query } = service({});
    await expect(zones.addRacks('tenant', 'z', 1, 1, 1)).rejects.toThrow();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it('refuses more than 1000 cells before touching the database', async () => {
    const { zones, query } = service({ zone: { id: 'z', warehouse_id: 'w' } });
    await expect(zones.addRacks('tenant', 'z', 50, 20, 50)).rejects.toThrow(/1000/);
    expect(query).not.toHaveBeenCalled();
  });
});
