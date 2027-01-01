import { INestApplication } from '@nestjs/common';
import { createPrivateKey, randomUUID } from 'crypto';
import * as bcrypt from 'bcryptjs';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { run } from '../scripts/license';
import { ReplenishmentScheduler } from '../src/modules/optimization/application/services/replenishment-scheduler';
import { ReplenishmentService } from '../src/modules/optimization/application/services/replenishment.service';
import { LICENSE_KEYS } from '../src/modules/organization/application/license.service';
import { License, signLicense } from '../src/modules/organization/domain/license';
import { runAsSystem } from '../src/shared/database/tenant-context';
import { createE2eApp } from './create-e2e-app';

/**
 * The way of a paid licence over HTTP: the seller's tool makes a throwaway key and issues files, the client
 * installs them, and every limit holds in the API, the exchange by key and the background job.
 */
describe('Paid licence (e2e)', () => {
  let app: INestApplication;
  let ds: DataSource;
  let platform = '';
  let admin = '';
  let apiKey = '';
  let warehouseId = '';
  const tag = randomUUID().slice(0, 8);
  const [vendor, client] = [randomUUID(), randomUUID()];
  const password = `Synthetic-${tag}-Passw0rd!`;
  const dir = mkdtempSync(join(tmpdir(), 'license-e2e-'));
  const key = join(dir, 'seller.pem');
  const query = (sql: string, params: unknown[] = []) => runAsSystem(() => ds.query(sql, params));
  const send = (method: 'get' | 'post' | 'put', path: string, token: string, body?: object) =>
    request(app.getHttpServer())
      [method](`/api/v1/${path}`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  const install = (license: string, organization = client) =>
    send('post', `platform/organizations/${organization}/license`, platform, {
      license,
      reason: 'договор',
    });
  const answer = (res: request.Response) => [res.status, res.body.code];

  /** What the seller does on their own computer. */
  function issue(organizationId: string, terms: string[], sellerKey = key): string {
    const out = join(dir, `${randomUUID()}.lic`);
    run(
      [
        ...['issue', '--key', sellerKey, '--organization-id', organizationId],
        ...['--organization', 'ООО «Клиент»', '--out', out, ...terms],
      ],
      () => undefined,
    );
    return readFileSync(out, 'utf8');
  }
  /** The tool works in whole days; this licence ends in a moment. */
  function endingIn(ms: number, issuedAt = new Date()): string {
    const license: License = {
      id: randomUUID(),
      organizationId: client,
      organizationName: 'ООО «Клиент»',
      ...{ plan: 'BUSINESS', modules: null, maxUsers: 50, maxWarehouses: 1 },
      issuedAt: issuedAt.toISOString(),
      expiresAt: new Date(Date.now() + ms).toISOString(),
    };
    return signLicense(license, createPrivateKey(readFileSync(key)));
  }
  /** Whether the background job works for the client. */
  async function replenished(): Promise<boolean> {
    const spy = jest
      .spyOn(app.get(ReplenishmentService, { strict: false }), 'generateTasks')
      .mockResolvedValue({ created: 0 } as never);
    await app.get(ReplenishmentScheduler, { strict: false }).tick();
    const tenants = spy.mock.calls.map(([tenantId]) => tenantId);
    spy.mockRestore();
    return tenants.includes(client);
  }

  beforeAll(async () => {
    let pem = '';
    run(['keygen', '--key', key], (line) => {
      if (line.startsWith('-----BEGIN PUBLIC KEY-----')) pem = line;
    });
    app = await createE2eApp((b) => b.overrideProvider(LICENSE_KEYS).useValue([pem]));
    ds = app.get(DataSource);
    const hash = await bcrypt.hash(password, 12);
    const tokens: string[] = [];
    for (const [tenantId, slug] of [
      [vendor, `synthetic-lic-v-${tag}`],
      [client, `synthetic-lic-c-${tag}`],
    ]) {
      await query(
        `INSERT INTO tenants (id, name, slug, subscription_status, activated_at, trial_started_at, trial_ends_at)
         VALUES ($1, 'Synthetic licence', $2, 'TRIAL', now(), now(), now() + interval '30 days')`,
        [tenantId, slug],
      );
      const [user] = await query(
        `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active)
         VALUES (gen_random_uuid(), $1, $2, $3, 'Synthetic', 'Admin', 'SUPER_ADMIN', true) RETURNING id`,
        [tenantId, `lic-${tag}@example.invalid`, hash],
      );
      if (tenantId === vendor)
        await query(
          `INSERT INTO platform_admins (user_id, role) VALUES ($1, 'PLATFORM_SUPER_ADMIN')`,
          [user.id],
        );
      const session = await request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .set('X-Forwarded-For', `2001:db8::${tag.slice(0, 4)}:${tag.slice(4)}`)
        .send({ email: `lic-${tag}@example.invalid`, password, tenantSlug: slug });
      tokens.push(session.body.data.accessToken);
    }
    [platform, admin] = tokens;
  }, 60_000);

  afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    if (ds?.isInitialized) {
      const both = [[vendor, client]];
      await query(
        `DELETE FROM platform_audit_log WHERE target_tenant_id = ANY($1::uuid[])
           OR actor_user_id IN (SELECT id FROM users WHERE tenant_id = ANY($1::uuid[]))`,
        both,
      );
      await query(
        `DELETE FROM platform_admins WHERE user_id IN (SELECT id FROM users WHERE tenant_id = ANY($1::uuid[]))`,
        both,
      );
      for (const table of ['employee_warehouses', 'products'])
        await query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, both);
      await query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, both);
    }
    await app?.close();
  });

  it('the trial opens every module', async () => {
    const res = await send('post', 'warehouses', admin, { name: 'Главный', code: 'MAIN' });
    expect(res.status).toBe(201);
    warehouseId = res.body.data.id;
    const base = `optimization/warehouses/${warehouseId}`;
    for (const path of ['replenishment/settings', 'slotting/settings'])
      expect((await send('get', `${base}/${path}`, admin)).status).toBe(200);
    expect(await replenished()).toBe(true);
    const created = await send('post', 'integration-keys', admin, { name: 'ERP', canWrite: true });
    apiKey = created.body.data.key;
  });

  it('a foreign signature, another organisation, a past end and a changed text are refused', async () => {
    const terms = ['--plan', 'BUSINESS', '--expires', '2099-01-31'];
    const strange = join(dir, 'stranger.pem');
    run(['keygen', '--key', strange], () => undefined);
    expect(answer(await install(issue(client, terms, strange)))).toEqual([422, 'LICENSE_INVALID']);
    const other = await install(issue(randomUUID(), terms));
    expect(answer(other)).toEqual([422, 'LICENSE_OTHER_ORGANIZATION']);
    const past = await install(endingIn(-1000, new Date(Date.now() - 86_400_000)));
    expect(answer(past)).toEqual([422, 'LICENSE_EXPIRED']);
    const text = issue(client, terms);
    const [prefix, , signature] = text.split('.');
    const more = Buffer.from(JSON.stringify({ maxUsers: 999 })).toString('base64url');
    const forged = await install(`${prefix}.${more}.${signature}`);
    expect(answer(forged)).toEqual([422, 'LICENSE_INVALID']);
    // The client's own administrator is not the seller's.
    const own = await send('post', `platform/organizations/${client}/license`, admin, {
      license: text,
      reason: 'сам себе',
    });
    expect(own.status).toBe(403);
  });

  it('«Базовый»: ten users, one warehouse and the two chosen modules, in the API and in the background', async () => {
    const text = issue(client, [
      ...['--plan', 'STARTER', '--modules', 'SLOTTING,LOADING', '--expires', '2099-01-31'],
    ]);
    const installed = await install(text);
    expect(installed.status).toBeLessThan(300);
    expect(installed.body.data).toMatchObject({ maxUsers: 10, maxWarehouses: 1 });
    expect((await install(text)).body.data).toMatchObject({ changed: false, maxUsers: 10 });

    const second = await send('post', 'warehouses', admin, { name: 'Второй', code: 'TWO' });
    expect(answer(second)).toEqual([409, 'PLAN_WAREHOUSE_LIMIT']);
    const hire = (n: number) =>
      send('post', 'employees', admin, {
        email: `worker-${n}-${tag}@example.invalid`,
        password,
        firstName: 'Synthetic',
        lastName: 'Worker',
        role: 'WORKER',
        warehouseId,
      });
    for (let n = 2; n <= 10; n++) expect((await hire(n)).status).toBe(201);
    expect(answer(await hire(11))).toEqual([409, 'PLAN_USER_LIMIT']);
    // An import repeated at the limit still tells who is there already.
    expect(answer(await hire(2))).toEqual([409, 'ALREADY_EXISTS']);

    const base = `optimization/warehouses/${warehouseId}`;
    const status = async (path: string) => answer(await send('get', path, admin));
    expect((await status(`${base}/slotting/settings`))[0]).toBe(200);
    expect((await status('optimization/vehicles'))[0]).toBe(200);
    const closed = [403, 'PLAN_MODULE_REQUIRED'];
    expect(await status(`${base}/replenishment/settings`)).toEqual(closed);
    expect(await status(`${base}/workforce/live`)).toEqual(closed);
    const view = await send('get', 'organization/capabilities', admin);
    expect(view.body.data).toMatchObject({
      subscriptionStatus: 'ACTIVE',
      licenseEndsAt: '2099-02-01T00:00:00.000Z',
      modules: ['SLOTTING', 'LOADING'],
    });
    expect(await replenished()).toBe(false);
  }, 60_000);

  it('a renewal to «Расширенный» opens the rest; a pause closes everything and its end returns it', async () => {
    const wide = await install(issue(client, ['--plan', 'BUSINESS', '--expires', '2099-12-31']));
    expect(wide.body.data).toMatchObject({ changed: true, maxUsers: 50, maxWarehouses: 1 });
    const settings = () =>
      send('get', `optimization/warehouses/${warehouseId}/replenishment/settings`, admin);
    expect((await settings()).status).toBe(200);
    expect(await replenished()).toBe(true);

    const subscription = `platform/organizations/${client}/subscription`;
    const paused = await send('post', `${subscription}/status`, platform, {
      status: 'SUSPENDED',
      reason: 'не оплачено',
    });
    expect(paused.status).toBeLessThan(300);
    expect(answer(await settings())).toEqual([403, 'SUBSCRIPTION_SUSPENDED']);
    expect(await replenished()).toBe(false);
    const resumed = await send('post', `${subscription}/resume`, platform, { reason: 'оплачено' });
    expect(resumed.status).toBeLessThan(300);
    expect((await settings()).status).toBe(200);
  });

  it('after the end the data can be read and unloaded but not changed; a new licence continues the work', async () => {
    const product = (sku: string) =>
      send('post', 'inventory/products', admin, { sku, name: sku, unit: 'PIECE' });
    const exchange = (method: 'get' | 'put', path: string, body?: object) =>
      request(app.getHttpServer())
        [method](`/api/v1/integration/${path}`)
        .set('X-API-Key', apiKey)
        .send(body);
    const items = { items: [{ sku: 'ERP-1', name: 'ERP' }] };
    expect((await product('LIC-1')).status).toBe(201);
    expect(answer(await product('LIC-1'))).toEqual([409, 'ALREADY_EXISTS']);
    expect((await install(endingIn(1500))).status).toBeLessThan(300);
    await new Promise((resolve) => setTimeout(resolve, 1600));

    const readOnly = [403, 'SUBSCRIPTION_READ_ONLY'];
    expect(answer(await product('LIC-2'))).toEqual(readOnly);
    expect(answer(await exchange('put', 'products', items))).toEqual(readOnly);
    expect(await replenished()).toBe(false);
    const list = await send('get', 'inventory/products', admin);
    expect(list.body.data.items).toMatchObject([{ sku: 'LIC-1' }]);
    expect((await exchange('get', 'stock?warehouse=MAIN')).status).toBe(200);
    const view = await send('get', 'organization/capabilities', admin);
    expect(view.body.data).toMatchObject({ subscriptionStatus: 'EXPIRED', readOnly: true });
    // Signing in still works, so the data stays reachable.
    const session = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        email: `lic-${tag}@example.invalid`,
        password,
        tenantSlug: `synthetic-lic-c-${tag}`,
      });
    expect(session.status).toBeLessThan(300);

    const renewed = await install(issue(client, ['--plan', 'BUSINESS', '--expires', 'never']));
    expect(renewed.body.data).toMatchObject({ changed: true });
    expect((await product('LIC-2')).status).toBe(201);
    expect((await exchange('put', 'products', items)).status).toBe(200);

    // Ten people work here; a licence for five stops new ones, not the work.
    const narrow = await install(
      issue(client, ['--plan', 'ENTERPRISE', '--max-users', '5', '--expires', 'never']),
    );
    expect(narrow.body.data).toMatchObject({ maxUsers: 5, users: 10, overLimit: true });
    expect((await product('LIC-3')).status).toBe(201);
    const extra = await send('post', 'employees', admin, {
      email: `extra-${tag}@example.invalid`,
      password,
      firstName: 'Synthetic',
      lastName: 'Worker',
      role: 'WORKER',
      warehouseId,
    });
    expect(answer(extra)).toEqual([409, 'PLAN_USER_LIMIT']);
  }, 60_000);
});
