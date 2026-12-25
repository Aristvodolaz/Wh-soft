import { DefaultStorageService, DefaultStorageStore } from './default-storage.service';
import {
  defaultStorageIds,
  SYSTEM_DEFAULT_CODE,
  assertDeletable,
  isSystemDefaultCode,
} from '../domain/system-storage';
import { DefaultStorageIds } from '../domain/system-storage';

/**
 * Fake that mirrors the SQL semantics: unique (tenant, code) for warehouses, (warehouse, code) for
 * zones, (zone, code) for cells. A conflicting insert is ignored and the existing row's id is kept.
 * Integration coverage against PostgreSQL is in the gated pg spec.
 */
class FakeStore implements DefaultStorageStore {
  warehouses = new Map<string, { id: string; tenantId: string; code: string }>();
  zones = new Map<string, { id: string; warehouseId: string; code: string }>();
  cells = new Map<string, { id: string; zoneId: string; code: string }>();
  inserts = 0;

  async ensure(tenantId: string, ids: DefaultStorageIds) {
    const wKey = `${tenantId}|${ids.warehouse.code}`;
    if (!this.warehouses.has(wKey)) {
      this.warehouses.set(wKey, { id: ids.warehouse.id, tenantId, code: ids.warehouse.code });
      this.inserts++;
    }
    const w = this.warehouses.get(wKey)!;
    const zKey = `${w.id}|${ids.zone.code}`;
    if (!this.zones.has(zKey)) {
      this.zones.set(zKey, { id: ids.zone.id, warehouseId: w.id, code: ids.zone.code });
      this.inserts++;
    }
    const z = this.zones.get(zKey)!;
    const cKey = `${z.id}|${ids.cell.code}`;
    if (!this.cells.has(cKey)) {
      this.cells.set(cKey, { id: ids.cell.id, zoneId: z.id, code: ids.cell.code });
      this.inserts++;
    }
    const c = this.cells.get(cKey)!;
    return { warehouseId: w.id, zoneId: z.id, cellId: c.id };
  }
}

describe('DefaultStorageService', () => {
  it('creates a default warehouse, zone and cell on first call', async () => {
    const store = new FakeStore();
    const result = await new DefaultStorageService(store).ensureForTenant('tenant-a');
    expect(store.warehouses.size).toBe(1);
    expect(store.zones.size).toBe(1);
    expect(store.cells.size).toBe(1);
    expect(result.warehouseId).toBe(defaultStorageIds('tenant-a').warehouse.id);
  });

  it('is idempotent: a second call creates nothing and returns the same ids', async () => {
    const store = new FakeStore();
    const svc = new DefaultStorageService(store);
    const first = await svc.ensureForTenant('tenant-a');
    const insertsAfterFirst = store.inserts;
    const second = await svc.ensureForTenant('tenant-a');
    expect(second).toEqual(first);
    expect(store.inserts).toBe(insertsAfterFirst);
  });

  it('keeps an existing row with the same code and returns its id, not the seed id', async () => {
    const store = new FakeStore();
    const seed = defaultStorageIds('tenant-a');
    store.warehouses.set(`tenant-a|${SYSTEM_DEFAULT_CODE}`, {
      id: 'pre-existing-warehouse',
      tenantId: 'tenant-a',
      code: SYSTEM_DEFAULT_CODE,
    });
    const result = await new DefaultStorageService(store).ensureForTenant('tenant-a');
    expect(result.warehouseId).toBe('pre-existing-warehouse');
    expect(result.warehouseId).not.toBe(seed.warehouse.id);
  });

  it('gives different tenants different stable ids', () => {
    expect(defaultStorageIds('tenant-a').warehouse.id).not.toBe(
      defaultStorageIds('tenant-b').warehouse.id,
    );
    expect(defaultStorageIds('tenant-a').warehouse.id).toBe(
      defaultStorageIds('tenant-a').warehouse.id,
    );
  });
});

describe('system default deletion guard', () => {
  it('recognises the reserved code and refuses to delete it', () => {
    expect(isSystemDefaultCode(SYSTEM_DEFAULT_CODE)).toBe(true);
    expect(isSystemDefaultCode('WH-01')).toBe(false);
    expect(() => assertDeletable(SYSTEM_DEFAULT_CODE)).toThrow(/cannot be deleted/);
    expect(() => assertDeletable('WH-01')).not.toThrow();
  });
});
