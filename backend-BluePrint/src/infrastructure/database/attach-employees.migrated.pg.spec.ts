import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AttachEmployeesToOnlyWarehouse1710000000091 } from './migrations/1710000000091-AttachEmployeesToOnlyWarehouse';

/** Needs a migrated database: RUN_STOCK_PG=1 and ORDERS_PG_* as in warehouse-flow.migrated.pg.spec.ts. */
const run = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

run('employees of an old version after the upgrade (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;

  beforeAll(async () => {
    ds = await new DataSource({
      type: 'postgres',
      host: process.env.ORDERS_PG_HOST ?? '127.0.0.1',
      port: Number(process.env.ORDERS_PG_PORT ?? 5432),
      username: process.env.ORDERS_PG_USER,
      password: process.env.ORDERS_PG_PASSWORD,
      database: process.env.ORDERS_PG_DATABASE,
      extra: { options: '-c app.system=on' },
    }).initialize();
  });
  afterAll(() => ds?.destroy());

  it('are attached only where the organisation has one active warehouse', async () => {
    const runner = ds.createQueryRunner();
    await runner.startTransaction(); // rolled back: other tests share the database
    try {
      const tenant = async (warehouses: boolean[]) => {
        const id = randomUUID();
        await runner.query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'T', $2)`, [id, id]);
        const ids: string[] = [];
        for (const active of warehouses) {
          const [{ id: warehouse }] = await runner.query(
            `INSERT INTO warehouses (tenant_id, name, code, is_active) VALUES ($1, 'W', $2, $3) RETURNING id`,
            [id, `W${ids.length}`, active],
          );
          ids.push(warehouse);
        }
        return { id, warehouses: ids };
      };
      const user = async (tenantId: string, active = true, access: string[] | null = null) => {
        const id = randomUUID();
        await runner.query(
          `INSERT INTO users (id, tenant_id, first_name, last_name, email, role, is_active, read_warehouse_ids)
           VALUES ($1, $2, 'A', 'B', $3, 'WORKER', $4, $5)`,
          [id, tenantId, `${id}@example.invalid`, active, access],
        );
        return id;
      };
      const one = await tenant([true, false]);
      const two = await tenant([true, true]);
      const worker = await user(one.id);
      const dismissed = await user(one.id, false);
      const elsewhere = await user(one.id, true, [one.warehouses[1]]);
      const undecided = await user(two.id);
      const attached = await user(two.id);
      await runner.query(
        `INSERT INTO employee_warehouses (tenant_id, user_id, warehouse_id) VALUES ($1, $2, $3)`,
        [two.id, attached, two.warehouses[1]],
      );

      const migration = new AttachEmployeesToOnlyWarehouse1710000000091();
      await migration.up(runner);
      await migration.up(runner);

      const rows = await runner.query(
        `SELECT user_id, warehouse_id FROM employee_warehouses WHERE tenant_id = ANY($1)`,
        [[one.id, two.id]],
      );
      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          { user_id: worker, warehouse_id: one.warehouses[0] },
          { user_id: attached, warehouse_id: two.warehouses[1] },
        ]),
      );
      expect(rows.map((r: { user_id: string }) => r.user_id)).not.toEqual(
        expect.arrayContaining([dismissed, elsewhere, undecided]),
      );
    } finally {
      await runner.rollbackTransaction();
      await runner.release();
    }
  });
});
