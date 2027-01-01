import { INestApplication } from '@nestjs/common';
import { generateKeyPairSync, randomUUID } from 'crypto';
import * as bcrypt from 'bcryptjs';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { LICENSE_KEYS } from '../src/modules/organization/application/license.service';
import { ORGANIZATION_CLOCK } from '../src/modules/organization/application/organization.service';
import { signLicense } from '../src/modules/organization/domain/license';
import { runAsSystem } from '../src/shared/database/tenant-context';
import { createE2eApp } from './create-e2e-app';

/**
 * The free period over HTTP: the stored end date in the zone of the organisation, and the whole way of a
 * MICRO company from its creation to the end of the trial, the extension and the plan.
 */
describe('Trial of a MICRO organisation (e2e)', () => {
  let app: INestApplication;
  let ds: DataSource;
  let platform = '';
  /** Clock of the administrative services; the real time when null. Access is always judged by the real time. */
  let clock: string | null = null;
  const tag = randomUUID().slice(0, 8);
  const [vendor, old] = [randomUUID(), randomUUID()];
  const password = `Synthetic-${tag}-Passw0rd!`;
  const tenants = [vendor, old];
  const query = (sql: string, params: unknown[] = []) => runAsSystem(() => ds.query(sql, params));
  const send = (method: 'get' | 'post', path: string, token: string, body?: object) =>
    request(app.getHttpServer())
      [method](`/api/v1/${path}`)
      .set('Authorization', `Bearer ${token}`)
      .send(body);
  const answer = (res: request.Response) => [res.status, res.body.code];
  /** The sign-in and invitation limits count by address, so each call comes from its own. */
  const address = () => `2001:db8::${randomUUID().slice(0, 4)}:${randomUUID().slice(0, 4)}`;
  const accept = (token: string) =>
    request(app.getHttpServer())
      .post('/api/v1/auth/invitations/accept')
      .set('X-Forwarded-For', address())
      .send({ token, password });
  async function login(email: string, tenantSlug: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', address())
      .send({ email, password, tenantSlug });
    expect(res.status).toBe(200);
    return res.body.data.accessToken;
  }
  const draft = (name: string) => ({
    name: `Synthetic ${name}`,
    slug: `synthetic-trial-${name}-${tag}`,
    operationalProfile: 'MICRO',
    industryProfile: 'RETAIL',
    provisioningKey: `trial-${name}-${tag}`,
  });
  async function create(name: string): Promise<string> {
    const res = await send('post', 'platform/organizations', platform, draft(name));
    expect(res.status).toBe(201);
    tenants.push(res.body.data.tenantId);
    return res.body.data.tenantId;
  }
  const manage = (id: string, path: string, body: object) =>
    send('post', `platform/organizations/${id}/${path}`, platform, body);
  const card = async (id: string) =>
    (await send('get', `platform/organizations/${id}`, platform)).body.data;

  beforeAll(async () => {
    app = await createE2eApp((b) =>
      b
        .overrideProvider(ORGANIZATION_CLOCK)
        .useValue(() => (clock ? new Date(clock) : new Date()))
        .overrideProvider(LICENSE_KEYS)
        .useValue([]),
    );
    ds = app.get(DataSource);
    const hash = await bcrypt.hash(password, 4);
    // `old` is a company activated under the former 30-day term.
    for (const [id, name] of [
      [vendor, 'vendor'],
      [old, 'old'],
    ]) {
      await query(
        `INSERT INTO tenants (id, name, slug, operational_profile, subscription_status, activated_at, trial_started_at, trial_ends_at)
         VALUES ($1, 'Synthetic trial', $2, 'MICRO', 'TRIAL', now() - interval '5 days', now() - interval '5 days', now() + interval '25 days')`,
        [id, `synthetic-trial-${name}-${tag}`],
      );
      await query(
        `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active)
         VALUES (gen_random_uuid(), $1, $2, $3, 'Synthetic', 'Admin', 'SUPER_ADMIN', true)`,
        [id, `trial-${tag}@example.invalid`, hash],
      );
    }
    await query(
      `INSERT INTO platform_admins (user_id, role) SELECT id, 'PLATFORM_SUPER_ADMIN' FROM users WHERE tenant_id = $1`,
      [vendor],
    );
    platform = await login(`trial-${tag}@example.invalid`, `synthetic-trial-vendor-${tag}`);
  }, 60_000);

  afterEach(() => {
    clock = null;
  });

  afterAll(async () => {
    if (ds?.isInitialized) {
      const all = [tenants];
      await query(
        `DELETE FROM platform_audit_log WHERE target_tenant_id = ANY($1::uuid[])
           OR actor_user_id IN (SELECT id FROM users WHERE tenant_id = ANY($1::uuid[]))`,
        all,
      );
      await query(
        `DELETE FROM platform_admins WHERE user_id IN (SELECT id FROM users WHERE tenant_id = ANY($1::uuid[]))`,
        all,
      );
      for (const table of [
        'inventory_movements',
        'inventory_items',
        'products',
        'organization_invitations',
      ])
        await query(`DELETE FROM ${table} WHERE tenant_id = ANY($1::uuid[])`, all);
      await query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, all);
    }
    await app?.close();
  });

  it.each([
    // activated at, zone, end: expected values are worked out by hand from the local calendar
    ['31 January → 30 April', '2027-01-31T20:30:00Z', 'Europe/Moscow', '2027-04-30T20:30:00.000Z'],
    [
      // 30 November 06:00 there is still 29 November in UTC
      '30 November → 29 February',
      '2027-11-29T20:00:00Z',
      'Asia/Vladivostok',
      '2028-02-28T20:00:00.000Z',
    ],
    ['29 February → 29 May', '2028-02-29T09:00:00Z', 'Europe/Moscow', '2028-05-29T09:00:00.000Z'],
    ['over the new year', '2026-12-31T20:59:00Z', 'Europe/Moscow', '2027-03-31T20:59:00.000Z'],
    ['into summer time', '2027-01-15T09:00:00Z', 'Europe/Berlin', '2027-04-15T08:00:00.000Z'],
    ['into winter time', '2027-08-15T08:00:00Z', 'Europe/Berlin', '2027-11-15T09:00:00.000Z'],
    ['skipped hour', '2026-12-14T07:30:00Z', 'America/New_York', '2027-03-14T07:30:00.000Z'],
    ['no zone given: UTC', '2027-01-31T20:30:00Z', undefined, '2027-04-30T20:30:00.000Z'],
  ])('activation, %s', async (_, at, timeZone, end) => {
    const id = await create(randomUUID().slice(0, 8));
    clock = at;
    const activated = await manage(id, 'activate', { timeZone });
    expect(activated.body.data).toMatchObject({ activated: true, trialEndsAt: end });
    expect(await card(id)).toMatchObject({ trialEndsAt: end, timeZone: timeZone ?? 'UTC' });
  });

  it('an extension counts calendar months from the stored end, and from today when it has passed', async () => {
    const id = await create('extend');
    clock = '2027-01-31T20:30:00Z';
    await manage(id, 'activate', { timeZone: 'Europe/Moscow' });
    const extend = async (preset: string, idempotencyKey: string) =>
      (await manage(id, 'trial/extend', { preset, reason: 'договорённость', idempotencyKey })).body
        .data;
    const month = { changed: true, trialEndsAt: '2027-05-30T20:30:00.000Z' };
    expect(await extend('MONTH_1', `first-${tag}`)).toMatchObject(month);
    expect(await extend('MONTH_1', `first-${tag}`)).toMatchObject({ ...month, changed: false });
    clock = '2027-11-30T09:00:00Z';
    expect(await extend('MONTH_3', `later-${tag}`)).toMatchObject({
      subscriptionStatus: 'TRIAL',
      trialEndsAt: '2028-02-29T09:00:00.000Z',
    });
  });

  it('creation, invitation, first receipt, issue, history, end, refusal, extension and plan', async () => {
    const email = `owner-${tag}@example.invalid`;
    const id = await create('chain');
    const again = await send('post', 'platform/organizations', platform, draft('chain'));
    expect(again.body.data).toEqual({ tenantId: id, created: false });

    const invite = () =>
      manage(id, 'invitations', { email, firstName: 'Synthetic', lastName: 'Owner' });
    expect((await invite()).status).toBe(409);
    const activate = () => manage(id, 'activate', { timeZone: 'Europe/Moscow' });
    const first = (await activate()).body.data;
    expect(first.activated).toBe(true);
    expect((await activate()).body.data).toMatchObject({
      activated: false,
      trialEndsAt: first.trialEndsAt,
    });

    const invited = (await invite()).body.data;
    expect((await invite()).status).toBe(409);
    const reissued = await send(
      'post',
      `platform/invitations/${invited.invitationId}/reissue`,
      platform,
      { reason: 'ссылка потеряна' },
    );
    expect((await accept(invited.token)).status).toBe(401);
    expect((await accept(reissued.body.data.token)).status).toBe(201);
    expect((await accept(reissued.body.data.token)).status).toBe(401);

    const owner = await login(email, draft('chain').slug);
    const view = async () => (await send('get', 'organization/capabilities', owner)).body.data;
    expect(await view()).toMatchObject({
      operationalProfile: 'MICRO',
      subscriptionStatus: 'TRIAL',
      trialEndsAt: first.trialEndsAt,
      readOnly: false,
    });

    const created = await send('post', 'micro/products', owner, {
      idempotencyKey: randomUUID(),
      name: 'Synthetic widget',
      openingBalance: 0,
    });
    expect(created.status).toBe(201);
    const product = `micro/products/${created.body.data.product.id}`;
    const move = (kind: 'receive' | 'issue', quantity: number, idempotencyKey = randomUUID()) =>
      send('post', `${product}/${kind}`, owner, { idempotencyKey, quantity });
    const key = randomUUID();
    expect((await move('receive', 10, key)).body.data.product.quantity).toBe(10);
    expect((await move('receive', 10, key)).body.data).toMatchObject({
      replayed: true,
      product: { quantity: 10 },
    });
    expect((await move('issue', 3)).body.data.product.quantity).toBe(7);
    expect((await move('issue', 8)).status).toBe(422);
    const history = async () =>
      (await send('get', 'micro/movements', owner)).body.data.items.map(
        (m: { type: string; quantity: number }) => [m.type, m.quantity],
      );
    const moves = [
      ['OUTBOUND', 3],
      ['INBOUND', 10],
    ];
    expect(await history()).toEqual(moves);

    const ending = await manage(id, 'trial/extend', {
      until: new Date(Date.now() + 86_400_000).toISOString(),
      reason: 'срок короче',
    });
    expect(ending.status).toBe(400);
    expect(ending.body.message).toMatch(/позже текущего окончания/);
    await query(`UPDATE tenants SET trial_ends_at = now() WHERE id = $1`, [id]);
    const readOnly = [403, 'SUBSCRIPTION_READ_ONLY'];
    expect(answer(await move('receive', 5))).toEqual(readOnly);
    expect(answer(await move('issue', 1))).toEqual(readOnly);
    expect(await view()).toMatchObject({ subscriptionStatus: 'EXPIRED', readOnly: true });
    expect((await send('get', product, owner)).body.data.quantity).toBe(7);
    expect(await history()).toEqual(moves);
    // A repeated activation is not a way to a second free period.
    expect((await activate()).body.data.activated).toBe(false);
    expect(answer(await move('receive', 5))).toEqual(readOnly);

    const extended = await manage(id, 'trial/extend', { preset: 'MONTH_3', reason: 'продление' });
    expect(extended.body.data).toMatchObject({ changed: true, subscriptionStatus: 'TRIAL' });
    expect((await move('receive', 5)).body.data.product.quantity).toBe(12);

    const plan = { plan: 'STARTER', modules: ['SLOTTING'], reason: 'договор' };
    expect((await manage(id, 'subscription/plan', plan)).status).toBe(200);
    const paid = await manage(id, 'subscription/status', { status: 'ACTIVE', reason: 'оплачено' });
    expect(paid.body.data.subscriptionStatus).toBe('ACTIVE');
    const second = await send('post', 'warehouses', owner, { name: 'Второй', code: 'TWO' });
    expect(answer(second)).toEqual([409, 'PLAN_WAREHOUSE_LIMIT']);
    expect((await move('issue', 2)).body.data.product.quantity).toBe(10);
  }, 60_000);

  it('a company activated under the 30-day term keeps its date and its records', async () => {
    const before = (await card(old)).trialEndsAt;
    const admin = await login(`trial-${tag}@example.invalid`, `synthetic-trial-old-${tag}`);
    // The first activation call creates the default storage; it must not touch the term.
    const activate = () => manage(old, 'activate', { timeZone: 'Asia/Yekaterinburg' });
    expect((await activate()).body.data).toMatchObject({ activated: false, trialEndsAt: before });
    const created = await send('post', 'micro/products', admin, {
      idempotencyKey: randomUUID(),
      name: 'Kept',
      openingBalance: 4,
    });
    expect(created.status).toBe(201);
    await activate();
    expect(await card(old)).toMatchObject({ trialEndsAt: before, timeZone: 'UTC' });
    const product = await send('get', `micro/products/${created.body.data.product.id}`, admin);
    expect(product.body.data.quantity).toBe(4);
    expect((await send('get', 'micro/movements', admin)).body.data.items).toHaveLength(1);
  });

  it('a delivery without the key of the seller refuses even a properly signed licence', async () => {
    const license = signLicense(
      {
        id: randomUUID(),
        organizationId: old,
        organizationName: 'Synthetic',
        ...{ plan: 'BUSINESS', modules: null, maxUsers: 50, maxWarehouses: 1 },
        issuedAt: new Date().toISOString(),
        expiresAt: null,
      },
      generateKeyPairSync('ed25519').privateKey,
    );
    const res = await manage(old, 'license', { license, reason: 'договор' });
    expect(answer(res)).toEqual([409, 'LICENSE_NO_KEY']);
    expect((await card(old)).subscriptionStatus).toBe('TRIAL');
  });
});
