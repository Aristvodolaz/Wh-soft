import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { Tenant } from '../../domain/entities/tenant.entity';
import { User } from '../../domain/entities/user.entity';
import { UserSession } from '../../domain/entities/user-session.entity';
import { SessionRepository } from './session.repository';
import { UserRepository } from './user.repository';

/** Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings, a migrated *_test database. */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('SessionRepository.findOpenAccess (PostgreSQL)', () => {
  let ds: DataSource;
  let sessions: SessionRepository;
  const [tenantId, otherTenantId, userId, sid, warehouseId] = Array.from({ length: 5 }, () =>
    randomUUID(),
  );

  beforeAll(async () => {
    if (!process.env.ORDERS_PG_DATABASE?.endsWith('_test'))
      throw new Error('ORDERS_PG_DATABASE must end with _test');
    ds = new DataSource({
      type: 'postgres',
      host: process.env.ORDERS_PG_HOST,
      port: Number(process.env.ORDERS_PG_PORT),
      database: process.env.ORDERS_PG_DATABASE,
      username: process.env.ORDERS_PG_USER,
      password: process.env.ORDERS_PG_PASSWORD,
      entities: [UserSession, User, Tenant],
    });
    await ds.initialize();
    sessions = new SessionRepository(ds.getRepository(UserSession));
    await ds.query(
      `INSERT INTO tenants (id, name, slug, subscription_status) VALUES ($1::uuid,'A',$1::text,'ACTIVE'), ($2::uuid,'B',$2::text,'ACTIVE')`,
      [tenantId, otherTenantId],
    );
    await ds.query(
      `INSERT INTO users (id, tenant_id, email, first_name, last_name, role, can_write, read_warehouse_ids)
       VALUES ($1, $2, 'a@a.ru', 'A', 'A', 'MANAGER', false, $3)`,
      [userId, tenantId, [warehouseId]],
    );
    await sessions.create({
      id: sid,
      tenantId,
      userId,
      refreshHash: 'h',
      expiresAt: new Date(Date.now() + 60_000),
      pin: false,
    });
  });
  afterAll(async () => {
    await ds?.query(`DELETE FROM tenants WHERE id = ANY($1)`, [[tenantId, otherTenantId]]);
    await ds?.destroy();
  });

  it('returns live role, access lists and subscription of an open session', async () => {
    await expect(sessions.findOpenAccess(sid, userId, tenantId)).resolves.toMatchObject({
      role: 'MANAGER',
      can_write: false,
      read_warehouse_ids: [warehouseId],
      subscription_status: 'ACTIVE',
      is_active: true,
    });
  });

  it('refuses another user or another organisation', async () => {
    await expect(sessions.findOpenAccess(sid, randomUUID(), tenantId)).resolves.toBeNull();
    await expect(sessions.findOpenAccess(sid, userId, otherTenantId)).resolves.toBeNull();
  });

  it.each([
    [
      'blocked user',
      `UPDATE users SET is_active = false WHERE id = $1`,
      `UPDATE users SET is_active = true WHERE id = $1`,
      userId,
    ],
    [
      'blocked organisation',
      `UPDATE tenants SET is_active = false WHERE id = $1`,
      `UPDATE tenants SET is_active = true WHERE id = $1`,
      tenantId,
    ],
    [
      'expired session',
      `UPDATE user_sessions SET expires_at = now() WHERE id = $1`,
      `UPDATE user_sessions SET expires_at = now() + interval '1 minute' WHERE id = $1`,
      sid,
    ],
    [
      'revoked session',
      `UPDATE user_sessions SET revoked_at = now() WHERE id = $1`,
      `UPDATE user_sessions SET revoked_at = null WHERE id = $1`,
      sid,
    ],
  ])('refuses a %s at once', async (_name, close, reopen, id) => {
    await ds.query(close, [id]);
    await expect(sessions.findOpenAccess(sid, userId, tenantId)).resolves.toBeNull();
    await ds.query(reopen, [id]);
    await expect(sessions.findOpenAccess(sid, userId, tenantId)).resolves.not.toBeNull();
  });

  it('counts parallel failed sign-ins one by one, locks at the limit and starts anew after the lock', async () => {
    const users = new UserRepository(ds.getRepository(User));
    const state = async () =>
      (
        await ds.query(
          `SELECT failed_login_attempts AS n, login_locked_until > now() AS locked FROM users WHERE id = $1`,
          [userId],
        )
      )[0];
    await Promise.all([1, 2, 3, 4].map(() => users.recordLoginFailure(userId, 5, 60_000)));
    expect(await state()).toEqual({ n: 4, locked: null });
    await users.recordLoginFailure(userId, 5, 60_000);
    expect(await state()).toEqual({ n: 5, locked: true });
    await ds.query(
      `UPDATE users SET login_locked_until = now() - interval '1 second' WHERE id = $1`,
      [userId],
    );
    await users.recordLoginFailure(userId, 5, 60_000);
    expect(await state()).toEqual({ n: 1, locked: null });
    await users.clearLoginAttempts(userId);
    expect(await state()).toEqual({ n: 0, locked: null });
  });
});
