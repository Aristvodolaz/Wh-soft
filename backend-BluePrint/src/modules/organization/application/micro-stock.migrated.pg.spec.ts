import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { CommandScopeService } from '../../../shared/tenant/command-scope.service';
import { InventoryService } from '../../inventory/application/services/inventory.service';
import { OrganizationProfile } from '../domain/organization-profile.entity';
import { TypeOrmDefaultStorageStore } from '../infrastructure/typeorm-default-storage.store';
import { DefaultStorageService } from './default-storage.service';
import { MicroStockService } from './micro-stock.service';
import { OrganizationService } from './organization.service';

/**
 * MICRO acceptance scenario against the MIGRATED schema (migrations 001 to 026 applied).
 * Gate: RUN_STOCK_PG=1 and ORDERS_PG_* connection settings, database name ending in _test.
 * Every tenant is tagged with the slug prefix `synthetic-micro-` and removed in afterAll.
 */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('MICRO stock flow (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  let micro: MicroStockService;
  let organization: OrganizationService;
  const tenants: string[] = [];

  async function newMicroTenant(
    role = 'WAREHOUSE_ADMIN',
  ): Promise<{ tenantId: string; userId: string }> {
    const tenantId = randomUUID();
    const userId = randomUUID();
    await ds.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Synthetic MICRO', $2)`, [
      tenantId,
      `synthetic-micro-${tenantId}`,
    ]);
    tenants.push(tenantId);
    await ds.query(
      `INSERT INTO users (id, tenant_id, first_name, last_name, email, role) VALUES ($1,$2,'Synthetic','Owner',$3,$4)`,
      [userId, tenantId, `synthetic-${userId}@example.invalid`, role],
    );
    await organization.onboardMicro(tenantId);
    return { tenantId, userId };
  }

  beforeAll(async () => {
    const need = [
      'ORDERS_PG_HOST',
      'ORDERS_PG_PORT',
      'ORDERS_PG_DATABASE',
      'ORDERS_PG_USER',
      'ORDERS_PG_PASSWORD',
    ];
    const missing = need.filter((n) => !process.env[n]);
    if (missing.length) throw new Error(`Set ${missing.join(', ')}`);
    if (!process.env.ORDERS_PG_DATABASE!.endsWith('_test'))
      throw new Error('Database name must end with _test');
    ds = new DataSource({
      type: 'postgres',
      host: process.env.ORDERS_PG_HOST,
      port: Number(process.env.ORDERS_PG_PORT),
      database: process.env.ORDERS_PG_DATABASE,
      username: process.env.ORDERS_PG_USER,
      password: process.env.ORDERS_PG_PASSWORD,
      entities: [OrganizationProfile],
    });
    await ds.initialize();
    organization = new OrganizationService(
      ds.getRepository(OrganizationProfile),
      () => new Date(),
      new DefaultStorageService(new TypeOrmDefaultStorageStore(ds)),
    );
    const inventory = new InventoryService(
      {} as never,
      {} as never,
      {} as never,
      ds,
      { publish: jest.fn() } as never,
      new CommandScopeService(ds),
    );
    micro = new MicroStockService(ds, organization, inventory);
  });

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    for (const id of tenants) {
      await ds.query(`DELETE FROM inventory_movements WHERE tenant_id = $1`, [id]);
      await ds.query(`DELETE FROM inventory_items WHERE tenant_id = $1`, [id]);
      await ds.query(`DELETE FROM products WHERE tenant_id = $1`, [id]);
      await ds.query(`DELETE FROM tenants WHERE id = $1 AND slug LIKE 'synthetic-micro-%'`, [id]);
    }
    await ds.destroy();
  });

  it('onboarding provisions one logical default location and a three-month trial', async () => {
    const { tenantId } = await newMicroTenant();
    const [counts] = await ds.query(
      `SELECT (SELECT count(*)::int FROM warehouses WHERE tenant_id = $1) AS w,
              (SELECT count(*)::int FROM cells WHERE tenant_id = $1) AS c`,
      [tenantId],
    );
    expect(counts).toEqual({ w: 1, c: 1 });
    const view = await organization.getCapabilities(tenantId);
    expect(view).toMatchObject({
      operationalProfile: 'MICRO',
      subscriptionStatus: 'TRIAL',
      readOnly: false,
    });
    await organization.onboardMicro(tenantId);
    const [again] = await ds.query(
      `SELECT count(*)::int AS w FROM warehouses WHERE tenant_id = $1`,
      [tenantId],
    );
    expect(again.w).toBe(1);
  });

  it('acceptance: opening 10, receive 5, issue 3 -> balance 12, history of three, idempotent, isolated', async () => {
    const a = await newMicroTenant();
    const b = await newMicroTenant();
    const [createKey, receiveKey, issueKey] = [randomUUID(), randomUUID(), randomUUID()];

    const created = await micro.createProduct(a.tenantId, a.userId, {
      idempotencyKey: createKey,
      name: 'Synthetic widget',
      openingBalance: 10,
      lowStockThreshold: 4,
    });
    const productId = created.product.id;
    expect(created.product).toMatchObject({ quantity: 10, status: 'IN_STOCK', unit: 'PIECE' });
    expect(created.product.sku).toMatch(/^P-/);

    await micro.receive(a.tenantId, a.userId, {
      idempotencyKey: receiveKey,
      productId,
      quantity: 5,
      note: 'delivery',
    });
    const issued = await micro.issue(a.tenantId, a.userId, {
      idempotencyKey: issueKey,
      productId,
      quantity: 3,
      note: 'sold',
    });
    expect(issued.product.quantity).toBe(12);

    const history = await micro.history(a.tenantId, { productId });
    expect(history.items.map((m) => [m.type, m.quantity, m.reason, m.isOpeningBalance])).toEqual([
      ['OUTBOUND', 3, 'sold', false],
      ['INBOUND', 5, 'delivery', false],
      ['INBOUND', 10, null, true],
    ]);
    expect(history.items[0].performedByName).toBe('Synthetic Owner');

    // Repeats with the same keys: no further stock effect, same movement id, replayed flag.
    const r1 = await micro.receive(a.tenantId, a.userId, {
      idempotencyKey: receiveKey,
      productId,
      quantity: 5,
      note: 'delivery',
    });
    const r2 = await micro.issue(a.tenantId, a.userId, {
      idempotencyKey: issueKey,
      productId,
      quantity: 3,
      note: 'sold',
    });
    const r3 = await micro.createProduct(a.tenantId, a.userId, {
      idempotencyKey: createKey,
      name: 'Synthetic widget',
      openingBalance: 10,
      lowStockThreshold: 4,
    });
    expect([r1.replayed, r2.replayed, r3.replayed]).toEqual([true, true, true]);
    expect(r2.product.quantity).toBe(12);
    expect((await micro.history(a.tenantId, { productId })).items).toHaveLength(3);
    expect((await micro.listProducts(a.tenantId)).total).toBe(1);

    // Same key, different payload is rejected, not applied.
    await expect(
      micro.receive(a.tenantId, a.userId, { idempotencyKey: receiveKey, productId, quantity: 99 }),
    ).rejects.toMatchObject({ status: 409 });
    expect((await micro.getProduct(a.tenantId, productId)).quantity).toBe(12);

    // The other tenant sees nothing and cannot change this stock.
    expect((await micro.listProducts(b.tenantId)).items).toEqual([]);
    expect((await micro.history(b.tenantId)).items).toEqual([]);
    await expect(micro.getProduct(b.tenantId, productId)).rejects.toMatchObject({ status: 404 });
    await expect(
      micro.receive(b.tenantId, b.userId, { idempotencyKey: randomUUID(), productId, quantity: 1 }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      micro.issue(b.tenantId, b.userId, { idempotencyKey: randomUUID(), productId, quantity: 1 }),
    ).rejects.toMatchObject({ status: 404 });
    expect((await micro.getProduct(a.tenantId, productId)).quantity).toBe(12);

    // The same key used by another tenant is a separate command (ledger is tenant-scoped).
    const other = await micro.createProduct(b.tenantId, b.userId, {
      idempotencyKey: createKey,
      name: 'Other',
      openingBalance: 1,
    });
    expect(other.replayed).toBe(false);
  });

  it('issuing more than is available is refused and changes nothing', async () => {
    const a = await newMicroTenant();
    const { product } = await micro.createProduct(a.tenantId, a.userId, {
      idempotencyKey: randomUUID(),
      name: 'Scarce',
      openingBalance: 2,
      lowStockThreshold: 2,
    });
    expect(product.status).toBe('LOW');
    await expect(
      micro.issue(a.tenantId, a.userId, {
        idempotencyKey: randomUUID(),
        productId: product.id,
        quantity: 3,
      }),
    ).rejects.toMatchObject({ status: 422 });
    expect((await micro.getProduct(a.tenantId, product.id)).quantity).toBe(2);
    expect((await micro.summary(a.tenantId)).lowStockCount).toBe(1);
  });

  it('concurrent issues with different keys stop at zero and leave the reserve of an order', async () => {
    const a = await newMicroTenant();
    const { product } = await micro.createProduct(a.tenantId, a.userId, {
      idempotencyKey: randomUUID(),
      name: 'Contested',
      openingBalance: 10,
    });
    await ds.query(`UPDATE inventory_items SET reserved_quantity = 3 WHERE tenant_id = $1`, [
      a.tenantId,
    ]);
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        micro.issue(a.tenantId, a.userId, {
          idempotencyKey: randomUUID(),
          productId: product.id,
          quantity: 2,
        }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    for (const r of results) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ status: 422 });
    }
    expect(await micro.getProduct(a.tenantId, product.id)).toMatchObject({
      quantity: 4,
      reserved: 3,
    });
  });

  it('duplicate SKU in one tenant is a conflict; the same SKU in another tenant is fine', async () => {
    const a = await newMicroTenant();
    const b = await newMicroTenant();
    const base = { name: 'Dup', sku: 'dup-1', openingBalance: 0 };
    await micro.createProduct(a.tenantId, a.userId, { ...base, idempotencyKey: randomUUID() });
    await expect(
      micro.createProduct(a.tenantId, a.userId, { ...base, idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      micro.createProduct(b.tenantId, b.userId, { ...base, idempotencyKey: randomUUID() }),
    ).resolves.toBeDefined();
  });

  it('concurrent repeats of one receive command apply once', async () => {
    const a = await newMicroTenant();
    const { product } = await micro.createProduct(a.tenantId, a.userId, {
      idempotencyKey: randomUUID(),
      name: 'Race',
      openingBalance: 0,
    });
    const key = randomUUID();
    const results = await Promise.allSettled(
      [1, 2, 3, 4].map(() =>
        micro.receive(a.tenantId, a.userId, {
          idempotencyKey: key,
          productId: product.id,
          quantity: 7,
        }),
      ),
    );
    expect((await micro.getProduct(a.tenantId, product.id)).quantity).toBe(7);
    expect(results.filter((r) => r.status === 'fulfilled' && !r.value.replayed)).toHaveLength(1);
  });

  it('a read-only subscription refuses stock writes but still allows reads', async () => {
    const a = await newMicroTenant();
    const { product } = await micro.createProduct(a.tenantId, a.userId, {
      idempotencyKey: randomUUID(),
      name: 'Frozen',
      openingBalance: 1,
    });
    await ds.query(`UPDATE tenants SET subscription_status = 'READ_ONLY' WHERE id = $1`, [
      a.tenantId,
    ]);
    await expect(
      micro.receive(a.tenantId, a.userId, {
        idempotencyKey: randomUUID(),
        productId: product.id,
        quantity: 1,
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect((await micro.getProduct(a.tenantId, product.id)).quantity).toBe(1);
  });
});
