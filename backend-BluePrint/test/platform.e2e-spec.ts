import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import * as bcrypt from 'bcryptjs';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { runAsSystem } from '../src/shared/database/tenant-context';
import { createE2eApp } from './create-e2e-app';

/**
 * Platform administration over HTTP, against the migrated test database.
 * Synthetic tenants and users are created per run and removed afterwards.
 */
describe('Platform administration (e2e)', () => {
  let app: INestApplication;
  let ds: DataSource;
  const query = (sql: string, params: unknown[]) => runAsSystem(() => ds.query(sql, params));
  const tag = randomUUID().slice(0, 8);
  const platformTenant = randomUUID();
  const tenantUser = randomUUID();
  const platformUser = randomUUID();
  const password = `Synthetic-${tag}-Passw0rd!`;
  const createdOrgs: string[] = [];

  beforeAll(async () => {
    app = await createE2eApp();
    ds = app.get(DataSource);
    const hash = await bcrypt.hash(password, 12);
    await query(`INSERT INTO tenants (id, name, slug) VALUES ($1, 'Synthetic E2E', $2)`, [
      platformTenant,
      `synthetic-e2e-p-${tag}`,
    ]);
    await query(
      `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active)
       VALUES ($1, $2, $3, $4, 'Synthetic', 'Platform', 'SUPER_ADMIN', true),
              ($5, $2, $6, $4, 'Synthetic', 'Tenant', 'SUPER_ADMIN', true)`,
      [
        platformUser,
        platformTenant,
        `platform-${tag}@example.invalid`,
        hash,
        tenantUser,
        `tenant-${tag}@example.invalid`,
      ],
    );
    await query(`INSERT INTO platform_admins (user_id, role) VALUES ($1, 'PLATFORM_SUPER_ADMIN')`, [
      platformUser,
    ]);
  });

  afterAll(async () => {
    if (ds?.isInitialized) {
      await query(
        `DELETE FROM platform_audit_log WHERE target_tenant_id = ANY($1::uuid[]) OR actor_user_id = $2`,
        [[...createdOrgs, platformTenant], platformUser],
      );
      await query(`DELETE FROM organization_invitations WHERE tenant_id = ANY($1::uuid[])`, [
        createdOrgs,
      ]);
      await query(`DELETE FROM platform_admins WHERE user_id = $1`, [platformUser]);
      await query(`DELETE FROM tenants WHERE id = ANY($1::uuid[])`, [
        [...createdOrgs, platformTenant],
      ]);
    }
    await app.close();
  });

  // One sign-in per account: the sign-in limit counts every test of a full run from one address.
  const tokens = new Map<string, string>();
  async function login(email: string): Promise<string> {
    const known = tokens.get(email);
    if (known) return known;
    const res = await request(app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({ email, password, tenantSlug: `synthetic-e2e-p-${tag}` })
      .expect(200);
    tokens.set(email, res.body.data.accessToken);
    return res.body.data.accessToken as string;
  }

  it('refuses the platform endpoints without a token', () =>
    request(app.getHttpServer()).get('/api/v1/platform/me').expect(401));

  it('refuses a tenant administrator who holds no platform grant', async () => {
    // Log in as the tenant user in the same synthetic tenant.
    const token = await login(`tenant-${tag}@example.invalid`);
    await request(app.getHttpServer())
      .get('/api/v1/platform/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
  });

  it('returns the platform role and its permissions to a platform administrator', async () => {
    const token = await login(`platform-${tag}@example.invalid`);
    const res = await request(app.getHttpServer())
      .get('/api/v1/platform/me')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(res.body.data.role).toBe('PLATFORM_SUPER_ADMIN');
    expect(res.body.data.permissions).toEqual(
      expect.arrayContaining(['ORGANIZATIONS_VIEW', 'PLATFORM_ADMINS_MANAGE']),
    );
  });

  it('shows the licence state and refuses a text that is not a signed licence', async () => {
    const token = await login(`platform-${tag}@example.invalid`);
    const url = `/api/v1/platform/organizations/${platformTenant}/license`;
    const state = await request(app.getHttpServer())
      .get(url)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(state.body.data).toMatchObject({ organizationId: platformTenant, licenses: [] });
    const refused = await request(app.getHttpServer())
      .post(url)
      .set('Authorization', `Bearer ${token}`)
      .send({ license: 'INVLIC1.bm90LWEtbGljZW5zZQ.bm8', reason: 'проверка' });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.body.code).toMatch(/^LICENSE_(NO_KEY|INVALID)$/);
    await request(app.getHttpServer())
      .get(url)
      .set('Authorization', `Bearer ${await login(`tenant-${tag}@example.invalid`)}`)
      .expect(403);
  });

  it('lists an organisation created through the API and finds it by search', async () => {
    const token = await login(`platform-${tag}@example.invalid`);
    const name = `Synthetic Listing ${tag}`;
    const created = await request(app.getHttpServer())
      .post('/api/v1/platform/organizations')
      .set('Authorization', `Bearer ${token}`)
      .send({
        name,
        slug: `synthetic-e2e-org-${tag}`,
        operationalProfile: 'MICRO',
        industryProfile: 'RETAIL',
        provisioningKey: `e2e-${tag}-${randomUUID().slice(0, 8)}`,
      })
      .expect(201);
    createdOrgs.push(created.body.data.tenantId);

    const listed = await request(app.getHttpServer())
      .get('/api/v1/platform/organizations')
      .query({ search: name, pageSize: 10 })
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(listed.body.data.total).toBe(1);
    expect(listed.body.data.items[0]).toMatchObject({
      name,
      subscriptionStatus: 'PENDING',
      isActive: true,
    });

    const post = (path: string, body: object) =>
      request(app.getHttpServer())
        .post(`/api/v1/platform/organizations/${created.body.data.tenantId}/${path}`)
        .set('Authorization', `Bearer ${token}`)
        .send(body);
    await post('activate', { timeZone: 'Asia/Yekaterinburg' }).expect(200);
    await post('time-zone', { timeZone: '+03:00', reason: 'an offset' }).expect(400);
    const change = { timeZone: 'Europe/Moscow', reason: 'moved', idempotencyKey: `zone-${tag}` };
    expect((await post('time-zone', change).expect(200)).body.data.changed).toBe(true);
    expect((await post('time-zone', change).expect(200)).body.data.changed).toBe(false);
    const history = await request(app.getHttpServer())
      .get(`/api/v1/platform/organizations/${created.body.data.tenantId}/history`)
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(history.body.data[0]).toMatchObject({
      operation: 'TIME_ZONE_CHANGED',
      previousValues: { timeZone: 'Asia/Yekaterinburg' },
      reason: 'moved',
    });
  });
});
