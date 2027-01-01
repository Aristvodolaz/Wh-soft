import { randomUUID } from 'crypto';
import { resolve } from 'path';
import { DataSource } from 'typeorm';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import { DispatchService } from './dispatch.service';
import { EmployeeCardService } from './employee-card.service';
import { WorkforceService } from './workforce.service';

/** Task distribution and the employee card on the MIGRATED schema. Gate: RUN_STOCK_PG=1, ORDERS_PG_*, a *_test database. */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('task distribution and employee card (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  let dispatch: DispatchService;
  let workforce: WorkforceService;
  let tenantId: string;
  let warehouseId: string;
  let manager: string;
  const tenants: string[] = [];

  const user = async (name: string, role = 'WORKER', onShift = true): Promise<string> => {
    const id = randomUUID();
    await ds.query(
      `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active)
       VALUES ($1,$2,$3,'x',$4,'X',$5,true)`,
      [id, tenantId, `${id}@example.test`, name, role],
    );
    await ds.query(
      `INSERT INTO employee_warehouses (tenant_id, user_id, warehouse_id) VALUES ($1,$2,$3)`,
      [tenantId, id, warehouseId],
    );
    if (onShift)
      await ds.query(
        `INSERT INTO employee_shifts (tenant_id, user_id, warehouse_id, starts_at, ends_at)
         VALUES ($1,$2,$3, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '7 hours')`,
        [tenantId, id, warehouseId],
      );
    return id;
  };
  const free = async (n: number, type = 'PICK'): Promise<string[]> =>
    (
      await ds.query(
        `INSERT INTO tasks (tenant_id, warehouse_id, type, title, quantity, priority)
         SELECT $1, $2, $3, 'Задание ' || n, 1 + n % 5,
                (ARRAY['LOW','NORMAL','HIGH','URGENT'])[1 + n % 4]::task_priority_enum
         FROM generate_series(1, $4::int) n RETURNING id`,
        [tenantId, warehouseId, type, n],
      )
    ).map((r: { id: string }) => r.id);
  const grouped = (tasks: Array<{ id: string; userId: string | null }>) => {
    const by = new Map<string, string[]>();
    for (const t of tasks) if (t.userId) by.set(t.userId, [...(by.get(t.userId) ?? []), t.id]);
    return [...by].map(([userId, taskIds]) => ({ userId, taskIds }));
  };
  const apply = (assignments: Array<{ userId: string; taskIds: string[] }>) =>
    dispatch.apply({ tenantId, id: manager }, warehouseId, assignments);
  const owners = (ids: string[]): Promise<Array<{ id: string; status: string; owner: string }>> =>
    ds.query(
      `SELECT id, status::text AS status, assigned_to AS owner FROM tasks WHERE id = ANY($1::uuid[])`,
      [ids],
    );

  beforeAll(async () => {
    if (!process.env.ORDERS_PG_DATABASE?.endsWith('_test')) {
      throw new Error('ORDERS_PG_DATABASE must end with _test');
    }
    ds = new DataSource({
      type: 'postgres',
      host: process.env.ORDERS_PG_HOST,
      port: Number(process.env.ORDERS_PG_PORT),
      database: process.env.ORDERS_PG_DATABASE,
      username: process.env.ORDERS_PG_USER,
      password: process.env.ORDERS_PG_PASSWORD,
      entities: [resolve(__dirname, '../../../../**/*.entity.ts')],
    });
    await ds.initialize();
  }, 30000);

  beforeEach(async () => {
    tenantId = randomUUID();
    warehouseId = randomUUID();
    tenants.push(tenantId);
    await ds.query(`INSERT INTO tenants (id, name, slug) VALUES ($1::uuid,'Dispatch',$2)`, [
      tenantId,
      `dispatch-${tenantId}`,
    ]);
    await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'W','W')`, [
      warehouseId,
      tenantId,
    ]);
    workforce = new WorkforceService(ds);
    dispatch = new DispatchService(ds, workforce, new CommandScopeService(ds));
    manager = await user('Manager', 'MANAGER', false);
  });

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    for (const table of [
      'tasks',
      'sync_operations',
      'employee_shifts',
      'employee_warehouses',
      'admin_actions',
      'users',
      'warehouses',
    ])
      await ds.query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, [tenants]);
    await ds.query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [tenants]);
    await ds.destroy();
  });

  it('proposes only to suitable people and changes nothing until applied', async () => {
    const worker = await user('Worker');
    await user('Off', 'WORKER', false);
    const readOnly = await user('ReadOnly');
    await ds.query(`UPDATE users SET can_write = false WHERE id = $1`, [readOnly]);
    const elsewhere = await user('Elsewhere');
    await ds.query(`UPDATE users SET read_warehouse_ids = ARRAY[$2::uuid] WHERE id = $1`, [
      elsewhere,
      randomUUID(),
    ]);
    const picks = await free(4);
    const [count] = await free(1, 'COUNT');

    const proposal = await dispatch.propose(tenantId, warehouseId);
    expect(proposal.tasks[0].priority).toBe('URGENT');
    const by = new Map(proposal.tasks.map((t) => [t.id, t]));
    expect(picks.map((id) => by.get(id)!.userId)).toEqual(picks.map(() => worker));
    expect(by.get(count)).toMatchObject({ userId: null, reason: 'NO_RIGHT' });
    expect((await owners(picks)).every((t) => t.status === 'PENDING')).toBe(true);

    expect(await apply(grouped(proposal.tasks))).toEqual({ assigned: 4, skipped: [] });
    expect((await owners(picks)).every((t) => t.owner === worker)).toBe(true);
    const again = await apply(grouped(proposal.tasks));
    expect(again).toMatchObject({ assigned: 0 });
    expect(again.skipped).toHaveLength(4);
    const log = await ds.query(`SELECT action, detail FROM admin_actions WHERE tenant_id = $1`, [
      tenantId,
    ]);
    expect(log).toEqual([{ action: 'TASKS_DISTRIBUTE', detail: { tasks: 4, employees: 1 } }]);
  });

  it('refuses as a whole: no right, ended shift, a foreign employee, a repeated task', async () => {
    const worker = await user('Worker');
    const off = await user('Off', 'WORKER', false);
    const [pick] = await free(1);
    const [count] = await free(1, 'COUNT');
    for (const wrong of [
      [{ userId: worker, taskIds: [pick, count] }],
      [
        { userId: worker, taskIds: [pick] },
        { userId: off, taskIds: [count] },
      ],
      [{ userId: randomUUID(), taskIds: [pick] }],
      [{ userId: worker, taskIds: [pick, pick] }],
    ])
      await expect(apply(wrong)).rejects.toMatchObject({ status: 422 });
    expect((await owners([pick, count])).map((t) => t.status)).toEqual(['PENDING', 'PENDING']);
  });

  it('leaves alone a task of another warehouse', async () => {
    const worker = await user('Worker');
    const other = randomUUID();
    await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'O','O')`, [
      other,
      tenantId,
    ]);
    const [id] = await free(1);
    await ds.query(`UPDATE tasks SET warehouse_id = $2 WHERE id = $1`, [id, other]);
    expect(await apply([{ userId: worker, taskIds: [id] }])).toEqual({
      assigned: 0,
      skipped: [id],
    });
  });

  it('two managers and workers at once: every task gets one owner', async () => {
    const [a, b] = [await user('A'), await user('B')];
    const ids = await free(200);
    const claims = ids.slice(0, 20).map((id) =>
      ds.query(
        `UPDATE tasks SET status = 'ASSIGNED', assigned_to = $2 WHERE id = $1 AND status = 'PENDING'
           AND assigned_to IS NULL RETURNING id`,
        [id, manager],
      ),
    );
    const [first, second] = await Promise.all([
      apply([{ userId: a, taskIds: ids }]),
      apply([{ userId: b, taskIds: [...ids].reverse() }]),
      ...claims,
    ]);
    const rows = await owners(ids);
    const of = (id: string) => rows.filter((r) => r.owner === id).length;
    expect(of(a)).toBe((first as { assigned: number }).assigned);
    expect(of(b)).toBe((second as { assigned: number }).assigned);
    expect(of(a) + of(b) + of(manager)).toBe(rows.filter((r) => r.owner).length);
    expect(rows.every((r) => (r.owner ? r.status === 'ASSIGNED' : r.status === 'PENDING'))).toBe(
      true,
    );
  });

  it('1000 free tasks and 50 employees: balanced, quick, applied in one go', async () => {
    const people = await Promise.all(Array.from({ length: 50 }, (_, i) => user(`W${i}`)));
    await free(1000);
    const started = Date.now();
    const proposal = await dispatch.propose(tenantId, warehouseId);
    const result = await apply(grouped(proposal.tasks));
    const applied = Date.now();
    expect(result).toEqual({ assigned: 1000, skipped: [] });
    const { staff } = await workforce.live(tenantId, warehouseId);
    const loads = staff.filter((s) => people.includes(s.userId)).map((s) => s.queuedMinutes);
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(4); // one longest task
    expect(applied - started).toBeLessThan(5000);
  }, 30000);

  it('card: real numbers, and no speed from a handful of tasks', async () => {
    const id = await user('Card');
    const cards = new EmployeeCardService(ds, workforce);
    const done = (n: number, minutes: number, status = 'COMPLETED') =>
      ds.query(
        `INSERT INTO tasks (tenant_id, warehouse_id, type, status, title, quantity, assigned_to, assigned_at, started_at, completed_at)
         SELECT $1, $2, 'PICK', $3::task_status_enum, 'T', 10, $4, NOW() - INTERVAL '3 hours',
                NOW() - make_interval(mins => $5::int + 1),
                CASE WHEN $3 = 'COMPLETED' THEN NOW() - INTERVAL '1 minute' END
         FROM generate_series(1, $6::int)`,
        [tenantId, warehouseId, status, id, minutes, n],
      );

    const empty = await cards.card(tenantId, warehouseId, id);
    expect(empty).toMatchObject({
      name: 'Card X',
      role: 'WORKER',
      access: null,
      attached: [{ id: warehouseId, name: 'W' }],
      coefficient: null,
      rejectedOperations: 0,
      total: { completed: 0, failed: 0, speedPct: null, qualityPct: null, avgMinutes: null },
    });
    expect(empty.weeks).toHaveLength(12);

    await done(4, 11);
    const few = await cards.card(tenantId, warehouseId, id);
    expect(few.total).toMatchObject({ completed: 4, speedPct: null, avgMinutes: null });

    await done(1, 11);
    await done(1, 11, 'FAILED');
    await ds.query(
      `INSERT INTO sync_operations (tenant_id, op_id, device_id, user_id, type, status)
       VALUES ($1, gen_random_uuid(), 'd', $2, 'TASK_COMPLETE', 'REJECTED')`,
      [tenantId, id],
    );
    // PICK norm: 1.5 + 0.4 · 10 = 5.5 minutes; done in 11.
    const card = await cards.card(tenantId, warehouseId, id);
    const five = { completed: 5, failed: 1, speedPct: 50, avgMinutes: 11, qualityPct: 83 };
    expect(card.total).toMatchObject(five);
    expect(card.byType).toMatchObject([{ type: 'PICK', ...five }]);
    expect(card.weeks[11]).toMatchObject(five);
    expect(card.currentShift).toMatchObject(five);
    expect(card.rejectedOperations).toBe(1);
    // Owner's decision of 2027-01-01: who works only on other warehouses is hidden from a limited reader.
    const second = randomUUID();
    const readSecond = () => cards.card(tenantId, warehouseId, id, 30, [second]);
    await expect(readSecond()).rejects.toMatchObject({ status: 404 });
    // Attached to the reader's warehouse too: neither the other one nor counters of the whole organization are shown.
    await ds.query(
      `INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1, $2, 'Second', $3)`,
      [second, tenantId, second.slice(0, 8)],
    );
    await ds.query(
      `INSERT INTO employee_warehouses (tenant_id, user_id, warehouse_id) VALUES ($1, $2, $3)`,
      [tenantId, id, second],
    );
    expect(await readSecond()).toMatchObject({
      attached: [{ id: second, name: 'Second' }],
      rejectedOperations: null,
    });
    await expect(cards.card(tenantId, warehouseId, randomUUID())).rejects.toMatchObject({
      status: 404,
    });
  });

  it('forecast: the usual inflow of the weekday appears after two weeks of history', async () => {
    await user('Worker');
    const day = (back: number, n: number) =>
      ds.query(
        `INSERT INTO tasks (tenant_id, warehouse_id, type, status, title, quantity, created_at)
         SELECT $1, $2, 'PICK', 'COMPLETED', 'T', 10,
                ((((NOW() AT TIME ZONE t.time_zone)::date - $3::int) + TIME '12:00') AT TIME ZONE t.time_zone)
         FROM tenants t, generate_series(1, $4::int) WHERE t.id = $1`,
        [tenantId, warehouseId, back, n],
      );
    await day(6, 4);
    const short = await workforce.forecast(tenantId, warehouseId);
    expect(short).toMatchObject({ historyWeeks: 0 });
    expect(short.days).toHaveLength(7);
    expect(short.days[1].expectedTasks).toBeNull();

    await day(13, 8);
    await day(15, 1);
    const { historyWeeks, days } = await workforce.forecast(tenantId, warehouseId);
    expect(historyWeeks).toBe(2);
    expect(days[1]).toMatchObject({ expectedTasks: 6, normMinutes: 33 }); // (4 + 8) / 2 at 5.5 min
    expect(days[2].expectedTasks).toBe(0);
    expect(days[0].fteAvailable).toBe(1);
    await expect(
      workforce.forecast(tenantId, warehouseId, { shiftMinutes: 60, breakMinutes: 60 }),
    ).rejects.toMatchObject({ status: 422 });
  });
});
