import { AppException } from '../exceptions/app.exception';
import { assertCommandScope, compositeLinkAllowed, ScopedRow } from './command-scope';
import { TENANT_COMPOSITE_FKS, TENANT_LINK_CHECKS } from './tenant-links';

const A = 'tenant-a';
const B = 'tenant-b';
const A1 = 'wh-a1';
const A2 = 'wh-a2';
const B1 = 'wh-b1';

function cell(id: string, tenantId: string, warehouseId: string, zoneType = 'STORAGE'): ScopedRow {
  return {
    id,
    tenantId,
    warehouseId,
    isActive: true,
    zoneType,
    zoneWarehouseId: warehouseId,
    zoneActive: true,
  };
}

function attempt(command: Parameters<typeof assertCommandScope>[0], writes: { n: number }): void {
  assertCommandScope(command);
  writes.n += 1;
}

describe('command scope matrix', () => {
  const home = { tenantId: A, warehouseId: A1 };

  it('rejects foreign ids for create, move, assign, order, and sync before write', () => {
    const cases: Array<Parameters<typeof assertCommandScope>[0]> = [
      { ...home, assignee: { id: 'user-b', tenantId: B, isActive: true } },
      { ...home, cells: [cell('cell-b', B, B1)], destinationIsStore: true },
      { ...home, cells: [cell('cell-a2', A, A2)], destinationIsStore: true },
      { ...home, products: [{ id: 'sku-b', tenantId: B, isActive: true }] },
      { ...home, order: { id: 'order-b', tenantId: B, warehouseId: B1 } },
      { ...home, inventoryItem: { id: 'item-b', tenantId: B, warehouseId: B1 } },
      { ...home, zone: { id: 'zone-b', tenantId: B, warehouseId: B1, isActive: true } },
    ];
    for (const command of cases) {
      const writes = { n: 0 };
      expect(() => attempt(command, writes)).toThrow(AppException);
      expect(writes.n).toBe(0);
    }
  });

  it('allows the same tenant and warehouse and rejects an inactive cell', () => {
    const writes = { n: 0 };
    attempt(
      {
        ...home,
        cells: [cell('cell-a', A, A1)],
        products: [{ id: 'sku-a', tenantId: A, isActive: true }],
      },
      writes,
    );
    expect(writes.n).toBe(1);
    const inactive = cell('cell-off', A, A1);
    inactive.isActive = false;
    expect(() => assertCommandScope({ ...home, cells: [inactive] })).toThrow(/inactive/);
  });

  it('rejects a shipping dock as a storage destination', () => {
    expect(() =>
      assertCommandScope({
        ...home,
        cells: [cell('dock', A, A1, 'SHIPPING')],
        destinationIsStore: true,
      }),
    ).toThrow(/cannot store/);
  });

  it('a composite key does not link a foreign tenant even when the parent id matches', () => {
    expect(compositeLinkAllowed(A, B, 'shared-id', 'shared-id')).toBe(false);
    expect(compositeLinkAllowed(A, A, 'shared-id', 'shared-id')).toBe(true);
    expect(TENANT_LINK_CHECKS.every((check) => !/DELETE/i.test(check.sql))).toBe(true);
    expect(
      TENANT_COMPOSITE_FKS.some((sql) => sql.includes('REFERENCES warehouses (tenant_id, id)')),
    ).toBe(true);
    expect(TENANT_LINK_CHECKS.some((check) => check.name === 'tasks.assignee')).toBe(true);
  });
});
