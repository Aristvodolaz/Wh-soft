import { INestApplication } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { runAsSystem } from '../src/shared/database/tenant-context';
import { createE2eApp } from './create-e2e-app';

/** Staffing routes through the real guards, validation and row-level security. */
describe('Workforce (e2e)', () => {
  let app: INestApplication;
  let ds: DataSource;
  const tag = randomUUID().slice(0, 8);
  const password = `Synthetic-${tag}-Passw0rd!`;
  const tenantId = randomUUID();
  const [warehouseId, closedWarehouse] = [randomUUID(), randomUUID()];
  const ids = { manager: randomUUID(), limited: randomUUID(), worker: randomUUID() };
  const tokens = {} as Record<keyof typeof ids, string>;
  let taskId: string;
  const query = (sql: string, params: unknown[]) => runAsSystem(() => ds.query(sql, params));
  const call = (
    method: 'get' | 'post',
    who: keyof typeof ids,
    path: string,
    body?: object,
    warehouse = warehouseId,
  ) =>
    request(app.getHttpServer())
      [method](`/api/v1/optimization/warehouses/${warehouse}/workforce/${path}`)
      .set('Authorization', `Bearer ${tokens[who]}`)
      .send(body);

  beforeAll(async () => {
    app = await createE2eApp();
    ds = app.get(DataSource);
    const slug = `synthetic-staff-${tag}`;
    await query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Synthetic staff', $2)`, [
      tenantId,
      slug,
    ]);
    for (const [id, code] of [
      [warehouseId, 'A'],
      [closedWarehouse, 'B'],
    ])
      await query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1, $2, $3, $3)`, [
        id,
        tenantId,
        code,
      ]);
    const hash = await bcrypt.hash(password, 4);
    for (const [name, role] of [
      ['manager', 'MANAGER'],
      ['limited', 'MANAGER'],
      ['worker', 'WORKER'],
    ] as Array<[keyof typeof ids, string]>) {
      await query(
        `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active, read_warehouse_ids)
         VALUES ($1, $2, $3, $4, $5, 'X', $6, true, $7)`,
        [
          ids[name],
          tenantId,
          `${name}-${tag}@example.invalid`,
          hash,
          name,
          role,
          name === 'limited' ? [warehouseId] : null,
        ],
      );
      const login = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', `2001:db8::${tag.slice(0, 4)}:${tag.slice(4)}`)
        .send({ email: `${name}-${tag}@example.invalid`, password, tenantSlug: slug });
      tokens[name] = login.body.data.accessToken;
    }
    await query(
      `INSERT INTO employee_warehouses (tenant_id, user_id, warehouse_id) VALUES ($1, $2, $3)`,
      [tenantId, ids.worker, warehouseId],
    );
    await query(
      `INSERT INTO employee_shifts (tenant_id, user_id, warehouse_id, starts_at, ends_at)
       VALUES ($1, $2, $3, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '4 hours')`,
      [tenantId, ids.worker, warehouseId],
    );
    [{ id: taskId }] = await query(
      `INSERT INTO tasks (tenant_id, warehouse_id, type, title, quantity) VALUES ($1, $2, 'PICK', 'Сборка', 3) RETURNING id`,
      [tenantId, warehouseId],
    );
  }, 60_000);

  afterAll(async () => {
    for (const table of [
      'tasks',
      'employee_shifts',
      'employee_warehouses',
      'admin_actions',
      'user_sessions',
      'users',
      'warehouses',
    ])
      await query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tenantId]);
    await query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    await app.close();
  });

  it('is closed to workers and to managers of other warehouses', async () => {
    for (const path of ['distribution', `employees/${ids.worker}`])
      await call('get', 'worker', path).expect(403);
    await call('get', 'limited', 'distribution', undefined, closedWarehouse).expect(403);
    await call('get', 'limited', 'distribution').expect(200);
  });

  it('validates the request', async () => {
    await call('post', 'manager', 'distribution', { assignments: [] }).expect(400);
    await call('post', 'manager', 'distribution', {
      assignments: [{ userId: ids.worker, taskIds: ['x'] }],
    }).expect(400);
    await call('get', 'manager', `employees/${ids.worker}?days=8`).expect(400);
  });

  it('proposes, applies once, and the card and the forecast answer', async () => {
    const proposal = (await call('get', 'manager', 'distribution').expect(200)).body.data;
    expect(proposal.tasks).toMatchObject([{ id: taskId, userId: ids.worker }]);
    const body = { assignments: [{ userId: ids.worker, taskIds: [taskId] }] };
    const answers = await Promise.all([
      call('post', 'manager', 'distribution', body),
      call('post', 'limited', 'distribution', body),
    ]);
    expect(answers.map((r) => r.status)).toEqual([200, 200]);
    expect(answers.map((r) => r.body.data.assigned).sort()).toEqual([0, 1]);

    const card = (await call('get', 'manager', `employees/${ids.worker}`).expect(200)).body.data;
    expect(card).toMatchObject({ role: 'WORKER', attached: [{ id: warehouseId }] });
    const forecast = (await call('get', 'manager', 'forecast').expect(200)).body.data;
    expect(forecast.days[0].byType.PICK).toMatchObject({ tasks: 1, uncoveredMinutes: 0 });
    expect(forecast.days[0].employees[0].plan).toMatchObject([{ type: 'PICK' }]);
  });
});
