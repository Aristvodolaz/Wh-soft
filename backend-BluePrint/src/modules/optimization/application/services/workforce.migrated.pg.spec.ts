import { randomUUID } from 'crypto';
import { resolve } from 'path';
import { DataSource } from 'typeorm';
import {
  addEmployeeShift,
  attachEmployee,
  cancelEmployeeShift,
  detachEmployee,
} from '../../../employees/application/employee-admin';
import { rowsOf } from '../../../../shared/database/rows-of';
import { WorkforceService } from './workforce.service';

/** Live workload on the MIGRATED schema. Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings, a *_test database. */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('live workload (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  const tenantId = randomUUID();
  const other = randomUUID();
  const warehouseId = randomUUID();
  const [busy, idle, away, manager] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];

  const shift = (userId: string, from: number, to: number) =>
    addEmployeeShift(ds, {
      id: randomUUID(),
      tenantId,
      actorId: manager,
      userId,
      warehouseId,
      startsAt: new Date(Date.now() + from * 60_000).toISOString(),
      endsAt: new Date(Date.now() + to * 60_000).toISOString(),
    });
  const task = (status: string, userId: string | null, started: number | null, ended?: number) =>
    ds.query(
      `INSERT INTO tasks (tenant_id, warehouse_id, type, status, title, quantity, assigned_to, assigned_at, started_at, completed_at)
       VALUES ($1,$2,'PICK',$3,'Сборка',10,$4, NOW() - INTERVAL '3 hours',
               NOW() + make_interval(mins => $5), NOW() + make_interval(mins => $6))`,
      [tenantId, warehouseId, status, userId, started, ended ?? null],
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
      extra: { options: '-c TimeZone=UTC' }, // CURRENT_DATE below is the day of the organization
      entities: [resolve(__dirname, '../../../../**/*.entity.ts')],
    });
    await ds.initialize();
    for (const id of [tenantId, other])
      await ds.query(`INSERT INTO tenants (id, name, slug) VALUES ($1::uuid,'Live',$2)`, [
        id,
        `live-${id}`,
      ]);
    await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'W','W')`, [
      warehouseId,
      tenantId,
    ]);
    for (const [id, name, role] of [
      [busy, 'Busy', 'WORKER'],
      [idle, 'Idle', 'WORKER'],
      [away, 'Away', 'WORKER'],
      [manager, 'Manager', 'MANAGER'],
    ]) {
      await ds.query(
        `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active)
         VALUES ($1,$2,$3,'x',$4,'X',$5,true)`,
        [id, tenantId, `${id}@example.test`, name, role],
      );
      await ds.query(
        `INSERT INTO employee_warehouses (tenant_id, user_id, warehouse_id) VALUES ($1,$2,$3)`,
        [tenantId, id, warehouseId],
      );
    }
  }, 30000);

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    for (const table of [
      'tasks',
      'employee_shifts',
      'employee_warehouses',
      'admin_actions',
      'users',
      'warehouses',
    ])
      await ds.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
    await ds.query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [[tenantId, other]]);
    await ds.destroy();
  });

  it('refuses a shift that ends before it starts or lasts more than a day', async () => {
    await expect(shift(busy, 60, 0)).rejects.toMatchObject({ status: 422 });
    await expect(shift(busy, 0, 25 * 60)).rejects.toMatchObject({ status: 422 });
  });

  it('shows who works, who waits, and the shift result; overlapping shifts count once', async () => {
    await shift(busy, -120, 240);
    await expect(shift(busy, -60, 300)).rejects.toMatchObject({ status: 409 }); // one shift at a time
    // Recorded before that rule: still counted once.
    await ds.query(
      `INSERT INTO employee_shifts (tenant_id, user_id, warehouse_id, starts_at, ends_at)
       VALUES ($1,$2,$3, now() - interval '60 minutes', now() + interval '300 minutes')`,
      [tenantId, busy, warehouseId],
    );
    await shift(idle, -120, 240);
    await shift(away, -600, -120);
    await task('COMPLETED', busy, -60, -40);
    await task('COMPLETED', busy, -400, -390); // before this shift, still in the 30-day rating
    await task('IN_PROGRESS', busy, -5);
    await task('ASSIGNED', busy, null);
    await task('ASSIGNED', away, null);
    await task('PENDING', null, null);

    const live = await new WorkforceService(ds).live(tenantId, warehouseId);
    expect(live).toMatchObject({ unassignedTasks: 1, offShiftTasks: 1 });
    expect(live.staff).toHaveLength(4);
    expect(live.employees.map((e) => e.userId)).toEqual([busy, idle]);
    expect(live.employees[0]).toMatchObject({
      current: { title: 'Сборка', minutes: 5 },
      queue: 1,
      idleMinutes: null,
      shift: { completed: 1, failed: 0, factMinutes: 20 },
    });
    expect(live.employees[1]).toMatchObject({ idleMinutes: 120, alerts: ['UNDERLOAD', 'IDLE'] });
    expect(live.rating).toMatchObject([{ userId: busy, completed: 2, qualityPct: 100 }]);
  });

  it('obeys the idle limit and shows nothing to another organization', async () => {
    const service = new WorkforceService(ds);
    const live = await service.live(tenantId, warehouseId, { idleMinutes: 180 });
    expect(live.employees[1].alerts).toEqual(['UNDERLOAD']);
    expect(await service.live(other, warehouseId)).toMatchObject({
      employees: [],
      staff: [],
      shifts: [],
      rating: [],
      unassignedTasks: 0,
    });
  });

  it('keeps a person on the warehouse until tasks and shifts are closed', async () => {
    const sql = {
      query: async (t: string, p?: unknown[]) => rowsOf(await ds.query(t, p)) as never,
    };
    const who = { tenantId, actorId: manager, userId: away, warehouseId };
    const shifts = async () =>
      (await new WorkforceService(ds).live(tenantId, warehouseId)).shifts.filter(
        (s) => s.userId === away,
      );
    const actions = async () =>
      (
        await ds.query(
          `SELECT action FROM admin_actions WHERE target_id = $1 AND action <> 'SHIFT' ORDER BY action`,
          [away],
        )
      ).map((r: { action: string }) => r.action);

    await expect(detachEmployee(sql, who)).rejects.toMatchObject({ status: 409 }); // open task
    await ds.query(`UPDATE tasks SET status = 'CANCELLED' WHERE assigned_to = $1`, [away]);
    await shift(away, -60, 60);
    await shift(away, 600, 900);
    await expect(detachEmployee(sql, who)).rejects.toMatchObject({ status: 409 }); // shifts
    const [running, planned] = await shifts();
    const wrongPerson = { ...who, userId: idle, shiftId: running.id };
    await expect(cancelEmployeeShift(sql, wrongPerson)).rejects.toMatchObject({ status: 404 });
    for (const { id } of [running, planned])
      await cancelEmployeeShift(sql, { ...who, shiftId: id });
    expect(await shifts()).toEqual([]);
    await expect(cancelEmployeeShift(sql, { ...who, shiftId: running.id })).rejects.toMatchObject({
      status: 404,
    });
    const left = await ds.query(`SELECT id FROM employee_shifts WHERE id = ANY($1::uuid[])`, [
      [running.id, planned.id],
    ]);
    expect(left).toEqual([{ id: running.id }]); // hours worked stay

    await detachEmployee(sql, who);
    await expect(shift(away, 0, 60)).rejects.toMatchObject({ status: 422 });
    await attachEmployee(sql, who);
    await attachEmployee(sql, who);
    expect(await actions()).toEqual([
      'SHIFT_CANCEL',
      'SHIFT_END',
      'WAREHOUSE_ADD',
      'WAREHOUSE_REMOVE',
    ]);
    await expect(attachEmployee(sql, { ...who, warehouseId: randomUUID() })).rejects.toMatchObject({
      status: 404,
    });
    await ds.query(`UPDATE users SET is_active = false WHERE id = $1`, [away]);
    await expect(attachEmployee(sql, who)).rejects.toMatchObject({ status: 422 });
  });

  it('gives known numbers for a shift over midnight, a person without tasks and cancelled work', async () => {
    const wh = randomUUID();
    const [night, empty, cancelled] = [randomUUID(), randomUUID(), randomUUID()];
    await ds.query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1,$2,'N','N')`, [
      wh,
      tenantId,
    ]);
    for (const [id, name] of [
      [night, 'A-night'],
      [empty, 'B-empty'],
      [cancelled, 'C-cancelled'],
    ]) {
      await ds.query(
        `INSERT INTO users (id, tenant_id, email, first_name, last_name, role) VALUES ($1,$2,$3,$4,'X','WORKER')`,
        [id, tenantId, `${id}@example.test`, name],
      );
      await ds.query(
        `INSERT INTO employee_warehouses (tenant_id, user_id, warehouse_id) VALUES ($1,$2,$3)`,
        [tenantId, id, wh],
      );
      // Began yesterday at 23:30 and still runs for two hours, whatever the time is now.
      await ds.query(
        `INSERT INTO employee_shifts (id, tenant_id, user_id, warehouse_id, starts_at, ends_at)
         VALUES (gen_random_uuid(),$1,$2,$3, CURRENT_DATE - interval '30 minutes', now() + interval '2 hours')`,
        [tenantId, id, wh],
      );
    }
    const add = (user: string, status: string, from: string, to: string | null, quantity = 10) =>
      ds.query(
        `INSERT INTO tasks (tenant_id, warehouse_id, type, status, title, quantity, assigned_to, assigned_at, started_at, completed_at)
         VALUES ($1,$2,'PICK',$3,'Сборка',$4,$5, ${from}, ${from}, ${to ?? 'NULL'})`,
        [tenantId, wh, status, quantity, user],
      );
    // PICK norm: 1.5 + 0.4 · 10 = 5.5 minutes. One task on each side of midnight, 11 minutes each.
    await add(
      night,
      'COMPLETED',
      `CURRENT_DATE - interval '25 minutes'`,
      `CURRENT_DATE - interval '14 minutes'`,
    );
    await add(
      night,
      'COMPLETED',
      `CURRENT_DATE - interval '10 minutes'`,
      `CURRENT_DATE + interval '1 minute'`,
    );
    // Two earlier night shifts, each with tasks before and after midnight: two shifts, not four.
    for (const n of [2, 3]) {
      await ds.query(
        `INSERT INTO employee_shifts (id, tenant_id, user_id, warehouse_id, starts_at, ends_at)
         VALUES (gen_random_uuid(),$1,$2,$3, CURRENT_DATE - $4::int - interval '2 hours', CURRENT_DATE - $4::int + interval '6 hours')`,
        [tenantId, night, wh, n],
      );
      for (const at of [`- interval '1 hour'`, `+ interval '1 hour'`]) {
        await add(
          night,
          'COMPLETED',
          `CURRENT_DATE - ${n} ${at}`,
          `CURRENT_DATE - ${n} ${at} + interval '11 minutes'`,
        );
      }
    }
    // Work cancelled just now: busy until then, so neither idle nor a failure.
    await add(cancelled, 'CANCELLED', `now() - interval '40 minutes'`, null);
    await add(cancelled, 'CANCELLED', 'NULL', null); // never started: no activity

    const service = new WorkforceService(ds);
    const live = await service.live(tenantId, wh);
    const by = new Map(live.employees.map((e) => [e.userId, e]));
    expect(by.get(night)!.shift).toMatchObject({
      completed: 2,
      failed: 0,
      factMinutes: 22,
      normMinutes: 11,
      speedPct: 50,
      qualityPct: 100,
    });
    expect(by.get(empty)).toMatchObject({
      current: null,
      queue: 0,
      loadPct: 0,
      alerts: ['UNDERLOAD', 'IDLE'],
      shift: { completed: 0, failed: 0, speedPct: null, qualityPct: null },
    });
    expect(by.get(cancelled)).toMatchObject({
      idleMinutes: 0,
      alerts: ['UNDERLOAD'],
      shift: { completed: 0, failed: 0, qualityPct: null },
    });
    expect(live.rating).toMatchObject([
      { userId: night, completed: 6, speedPct: 50, qualityPct: 100 },
    ]);

    // Two hours left × 0.85 = 102 minutes; 300 units are 121.5 minutes at the norm.
    await add(empty, 'ASSIGNED', 'NULL', null, 300);
    const loaded = (await service.live(tenantId, wh)).employees.find((e) => e.userId === empty)!;
    expect(loaded).toMatchObject({ queue: 1, loadPct: 119 });
    expect(loaded.alerts).toContain('OVERLOAD');

    const { coefficients, days } = await service.forecast(tenantId, wh);
    expect(coefficients).toEqual([
      expect.objectContaining({ userId: night, shiftsUsed: 3, tasksUsed: 6 }),
    ]);
    // (2 · 6 + 1 · 10) / 16: six tasks at half the speed against a prior of ten normal ones.
    expect(coefficients[0].coefficient).toBeCloseTo(1.375, 3);
    expect(days[0].fteAvailable).toBe(3); // tonight's people began yesterday and work today
  });
});
