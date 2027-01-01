import { INestApplication } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { AddressInfo } from 'net';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { RowChangeListener } from '../src/infrastructure/websocket/row-change-listener';
import { runAsSystem } from '../src/shared/database/tenant-context';
import { createE2eApp } from './create-e2e-app';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Socket.IO over the polling transport: the backend has no socket client library. */
class LiveClient {
  text = '';
  closed = false;
  private sid = '';
  private loop: Promise<void> = Promise.resolve();

  constructor(private readonly base: string) {}

  private url = () => `${this.base}/socket.io/?EIO=4&transport=polling&sid=${this.sid}`;
  private send = (packet: string) =>
    fetch(this.url(), { method: 'POST', body: packet, headers: { 'Content-Type': 'text/plain' } });

  async open(token: string): Promise<this> {
    const hello = await (await fetch(`${this.base}/socket.io/?EIO=4&transport=polling`)).text();
    this.sid = JSON.parse(hello.slice(1)).sid;
    await this.send(`40/ws,${JSON.stringify({ token })}`);
    this.loop = this.poll();
    await this.until(() => this.closed || this.text.includes('"connected"'));
    return this;
  }

  private async poll() {
    while (!this.closed) {
      const res = await fetch(this.url()).catch(() => null);
      if (!res?.ok) break;
      for (const packet of (await res.text()).split('\x1e')) {
        if (packet === '2') await this.send('3');
        else this.text += `${packet}\n`;
        if (packet.startsWith('41/ws') || packet === '1') this.closed = true;
      }
    }
    this.closed = true;
  }

  async until(done: () => boolean, ms = 5_000): Promise<boolean> {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (done()) return true;
    return done();
  }

  async replay(at: string): Promise<string> {
    await this.send(`42/ws,7["replay",${JSON.stringify({ at, tenantId: randomUUID() })}]`);
    await this.until(() => this.text.includes('43/ws,7'));
    return this.text.slice(this.text.indexOf('43/ws,7'));
  }

  async close() {
    if (!this.closed) await this.send('1').catch(() => undefined);
    this.closed = true;
    await this.loop;
  }
}

/** Two organisations, two warehouses: what a person limited to one warehouse can reach over HTTP and the live socket. */
describe('Warehouse scope over HTTP and WebSocket (e2e)', () => {
  let app: INestApplication;
  let ds: DataSource;
  let base: string;
  const tag = randomUUID().slice(0, 8);
  const password = `Synthetic-${tag}-Passw0rd!`;
  const [own, other] = [randomUUID(), randomUUID()];
  const wh = { open: randomUUID(), closed: randomUUID(), foreign: randomUUID() };
  const secret = { closed: `Закрытый-${tag}`, foreign: `Чужой-${tag}` };
  const ids = {
    admin: randomUUID(),
    limited: randomUUID(),
    worker: randomUUID(),
    hidden: randomUUID(),
    stranger: randomUUID(),
    apart: randomUUID(),
  };
  type Name = keyof typeof ids;
  const tokens = {} as Record<Name, string>;
  const sockets: LiveClient[] = [];
  let closedTask: string;
  const query = (sql: string, params: unknown[] = []) => runAsSystem(() => ds.query(sql, params));
  const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', who: Name, path: string) =>
    request(base)[method](`/api/v1/${path}`).set('Authorization', `Bearer ${tokens[who]}`);
  let address = 0;
  const signIn = async (name: Name) => {
    const res = await request(base)
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', `10.88.0.${(address += 1)}`)
      .send({
        email: `${name}@example.invalid`,
        password,
        tenantSlug: `scope-${name === 'stranger' ? 'b' : 'a'}-${tag}`,
      })
      .expect(200);
    tokens[name] = res.body.data.accessToken;
  };
  const live = async (name: Name) => {
    const client = await new LiveClient(base).open(tokens[name]);
    sockets.push(client);
    return client;
  };
  const shift = (warehouseId: string, hours = 1) => ({
    warehouseId,
    startsAt: new Date(Date.now() + hours * 3_600_000).toISOString(),
    endsAt: new Date(Date.now() + (hours + 1) * 3_600_000).toISOString(),
  });
  const staffing = () =>
    query(
      `SELECT user_id, warehouse_id FROM employee_warehouses WHERE tenant_id = ANY($1)
       UNION ALL SELECT user_id, warehouse_id FROM employee_shifts WHERE tenant_id = ANY($1)
       ORDER BY 1, 2`,
      [[own, other]],
    );
  const touch = (warehouseId: string) =>
    query(`UPDATE orders SET notes = $2 WHERE warehouse_id = $1`, [warehouseId, randomUUID()]);
  /** No name and no id of a warehouse the reader may not open. */
  const silent = (body: unknown, sent: string[] = []) => {
    // `path` repeats the address the caller has sent.
    const text = JSON.stringify(body, (key, value) => (key === 'path' ? undefined : value));
    for (const word of [...Object.values(secret), wh.closed, wh.foreign])
      if (!sent.includes(word)) expect(text).not.toContain(word);
  };

  beforeAll(async () => {
    app = await createE2eApp();
    await app.listen(0, '127.0.0.1');
    base = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    ds = app.get(DataSource);
    await app.get(RowChangeListener).listen(); // not started by itself under NODE_ENV=test
    for (const [id, letter] of [
      [own, 'a'],
      [other, 'b'],
    ])
      await query(
        `INSERT INTO tenants (id, name, slug, subscription_status) VALUES ($1, 'Synthetic scope', $2, 'ACTIVE')`,
        [id, `scope-${letter}-${tag}`],
      );
    for (const [id, tenant, name] of [
      [wh.open, own, `Открытый-${tag}`],
      [wh.closed, own, secret.closed],
      [wh.foreign, other, secret.foreign],
    ]) {
      await query(`INSERT INTO warehouses (id, tenant_id, name, code) VALUES ($1, $2, $3, $4)`, [
        id,
        tenant,
        name,
        id.slice(0, 8),
      ]);
      await query(
        `INSERT INTO orders (tenant_id, warehouse_id, order_number, type, status) VALUES ($1, $2, $3, 'OUTBOUND', 'DRAFT')`,
        [tenant, id, `N-${name}`],
      );
    }
    const hash = await bcrypt.hash(password, 4);
    for (const [name, role, list] of [
      ['admin', 'SUPER_ADMIN', null],
      ['limited', 'MANAGER', [wh.open]],
      ['worker', 'WORKER', null],
      ['hidden', 'WORKER', [wh.open, wh.closed]],
      ['apart', 'WORKER', null], // may open every warehouse, works only on the closed one
      ['stranger', 'SUPER_ADMIN', null],
    ] as Array<[Name, string, string[] | null]>) {
      await query(
        `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, read_warehouse_ids)
         VALUES ($1, $2, $3, $4, $5, 'X', $6, $7)`,
        [
          ids[name],
          name === 'stranger' ? other : own,
          `${name}@example.invalid`,
          hash,
          name,
          role,
          list,
        ],
      );
      await signIn(name);
    }
    for (const id of [wh.open, wh.closed])
      await query(
        `INSERT INTO employee_warehouses (tenant_id, user_id, warehouse_id) VALUES ($1, $2, $3)`,
        [own, ids.hidden, id],
      );
    [{ id: closedTask }] = await query(
      `INSERT INTO tasks (tenant_id, warehouse_id, type, title, quantity) VALUES ($1, $2, 'PICK', $3, 1) RETURNING id`,
      [own, wh.closed, `Сборка ${secret.closed}`],
    );
  }, 60_000);

  afterAll(async () => {
    await Promise.all(sockets.map((s) => s.close()));
    await query(`DELETE FROM domain_outbox WHERE tenant_id = ANY($1)`, [[own, other]]);
    for (const table of ['tasks', 'orders', 'admin_actions', 'employee_shifts', 'users'])
      await query(`DELETE FROM ${table} WHERE tenant_id = ANY($1)`, [[own, other]]);
    await query(`DELETE FROM tenants WHERE id = ANY($1)`, [[own, other]]);
    await app.close();
  });

  it('nobody is attached, given a shift, hired or given a task on a closed warehouse', async () => {
    const before = await staffing();
    const hire = (warehouseId: string) => ({
      email: `new-${randomUUID()}@example.invalid`,
      password,
      firstName: 'N',
      lastName: 'N',
      role: 'WORKER',
      warehouseId,
    });
    const attempts = (who: Name, target: string) => [
      call('put', who, `employees/${ids.worker}/warehouses/${target}`),
      call('delete', who, `employees/${ids.hidden}/warehouses/${target}`),
      call('post', who, `employees/${ids.hidden}/shifts`).send(shift(target)),
      call('delete', who, `employees/${ids.hidden}/warehouses/${target}/shifts/${randomUUID()}`),
      call('post', who, 'employees').send(hire(target)),
      call('post', who, 'tasks').send({ warehouseId: target, type: 'PICK', title: 'T' }),
      call('get', who, `optimization/warehouses/${target}/workforce/live`),
    ];
    for (const target of [wh.closed, wh.foreign]) {
      for (const attempt of attempts('limited', target)) {
        const res = await attempt;
        expect([res.status, res.body.code]).toEqual([403, 'WAREHOUSE_ACCESS_DENIED']);
        silent(res.body);
      }
    }
    for (const [path, body] of [
      [`tasks/${closedTask}/assign`, { userId: ids.hidden }],
      [`tasks/${closedTask}/cancel`, {}],
    ] as const) {
      const res = await call(path.endsWith('assign') ? 'patch' : 'post', 'limited', path).send(
        body,
      );
      expect(res.status).toBe(403);
      silent(res.body);
    }

    // An administrator without a list: another organisation's warehouse does not exist for them.
    for (const attempt of attempts('admin', wh.foreign).slice(0, 6)) {
      const res = await attempt;
      // Detaching what was never attached is an accepted repeat.
      expect([204, 404, 422]).toContain(res.status);
      silent(res.body, [wh.foreign]);
    }
    expect(await staffing()).toEqual(before);

    // The same commands work on the open warehouse.
    await call('post', 'limited', 'employees').send(hire(wh.open)).expect(201);
    await call('put', 'limited', `employees/${ids.worker}/warehouses/${wh.open}`).expect(204);
    await call('post', 'limited', `employees/${ids.worker}/shifts`)
      .send(shift(wh.open))
      .expect(201);
  });

  it('a limited manager sees no people who work only on closed warehouses', async () => {
    await query(
      `INSERT INTO employee_warehouses (tenant_id, user_id, warehouse_id) VALUES ($1, $2, $3)`,
      [own, ids.apart, wh.closed],
    );
    const seen = async (who: Name) =>
      (await call('get', who, 'users?limit=100').expect(200)).body.data.items.map(
        (u: { id: string }) => u.id,
      );
    const limited = await seen('limited');
    expect(limited).toEqual(expect.arrayContaining([ids.limited, ids.hidden, ids.admin]));
    expect(limited).not.toContain(ids.apart);
    expect(await seen('admin')).toContain(ids.apart);
    const card = `optimization/warehouses/${wh.open}/workforce/employees/${ids.apart}`;
    await call('get', 'limited', card).expect(404);
    await call('get', 'admin', card).expect(200);
  });

  it('lists and errors name no closed warehouse', async () => {
    for (const path of [
      'warehouses',
      'users',
      'orders',
      'tasks',
      `optimization/warehouses/${wh.open}/workforce/live`,
      `optimization/warehouses/${wh.open}/workforce/employees/${ids.hidden}`,
    ]) {
      const res = await call('get', 'limited', path).expect(200);
      silent(res.body);
    }
    silent((await call('get', 'limited', `tasks/${closedTask}`).expect(403)).body);
    const shifts = `employees/${ids.hidden}/shifts`;
    await call('post', 'admin', shifts).send(shift(wh.closed, 30)).expect(201);
    silent((await call('post', 'limited', shifts).send(shift(wh.open, 30)).expect(409)).body);
  });

  it('an open socket gets only its warehouses, and a narrowed or withdrawn access applies at once', async () => {
    await call('put', 'admin', `employees/${ids.limited}/warehouse-access`)
      .send({ warehouseIds: [wh.open, wh.closed] })
      .expect(204);
    const [all, some, foreign] = [
      await live('admin'),
      await live('limited'),
      await live('stranger'),
    ];
    const since = new Date(Date.now() - 1000).toISOString();

    await touch(wh.closed);
    expect(await some.until(() => some.text.includes(wh.closed))).toBe(true);
    expect(await all.until(() => all.text.includes(wh.closed))).toBe(true);

    await call('put', 'admin', `employees/${ids.limited}/warehouse-access`)
      .send({ warehouseIds: [wh.open] })
      .expect(204);
    some.text = all.text = '';
    await sleep(300);
    await touch(wh.closed);
    await touch(wh.open);
    await touch(wh.foreign);
    expect(await some.until(() => some.text.includes(wh.open))).toBe(true);
    expect(await all.until(() => all.text.includes(wh.closed))).toBe(true);
    expect(await foreign.until(() => foreign.text.includes(wh.foreign))).toBe(true);
    await sleep(700); // one more batch of changes
    silent(some.text);
    expect(all.text).not.toContain(wh.foreign);
    expect(foreign.text).not.toContain(wh.open);
    expect(foreign.text).not.toContain(wh.closed);
    expect(some.closed).toBe(false);

    // A reconnect asks for what it missed: the same limits.
    for (const [warehouseId, tenantId] of [
      [wh.open, own],
      [wh.closed, own],
      [wh.foreign, other],
    ])
      await query(
        `INSERT INTO domain_outbox (id, tenant_id, type, aggregate_id, payload, occurred_at)
         VALUES ($1, $2, 'inventory.moved', $3, $4, now())`,
        [randomUUID(), tenantId, randomUUID(), JSON.stringify({ warehouseId })],
      );
    await some.close();
    const again = await live('limited');
    const missed = await again.replay(since);
    expect(missed).toContain(wh.open);
    silent(missed);

    await call('post', 'admin', `employees/${ids.limited}/deactivate`).expect(201);
    expect(await again.until(() => again.closed, 3_000)).toBe(true);
    const refused = await live('limited');
    expect(refused.text).not.toContain('"connected"');
    await call('get', 'limited', 'warehouses').expect(401);
    expect(all.closed).toBe(false);
  }, 60_000);

  it('sign-out closes the open socket of that session only', async () => {
    const first = await live('worker');
    const old = tokens.worker;
    await signIn('worker');
    const second = await live('worker');
    await request(base)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${old}`)
      .expect(200);
    expect(await first.until(() => first.closed, 3_000)).toBe(true);
    expect(second.closed).toBe(false);
  }, 30_000);
});
