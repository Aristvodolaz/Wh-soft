import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'crypto';
import * as bcrypt from 'bcryptjs';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { totpCode } from '../src/modules/auth/domain/totp';
import { resetTwoFactor } from '../src/infrastructure/database/scripts/reset-two-factor';
import { runAsSystem } from '../src/shared/database/tenant-context';
import { createE2eApp } from './create-e2e-app';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function fromBase32(text: string): Buffer {
  const bits = Array.from(text, (c) => ALPHABET.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
}

/** Second factor over HTTP against the migrated test database. Synthetic users, removed afterwards. */
describe('Two-factor sign-in (e2e)', () => {
  let app: INestApplication;
  let ds: DataSource;
  const query = (sql: string, params: unknown[] = []) => runAsSystem(() => ds.query(sql, params));
  const tag = randomUUID().slice(0, 8);
  const slug = `synthetic-2fa-${tag}`;
  const tenantId = randomUUID();
  const password = `Synthetic-${tag}-Passw0rd!`;
  const ids = {
    admin: randomUUID(),
    platform: randomUUID(),
    manager: randomUUID(),
    worker: randomUUID(),
  };
  const env = { ...process.env };
  let address = 0;

  beforeAll(async () => {
    process.env.TWO_FACTOR_KEY = 'ab'.repeat(32);
    delete process.env.TWO_FACTOR_REQUIRED;
    app = await createE2eApp();
    ds = app.get(DataSource);
    const [hash, pin] = [await bcrypt.hash(password, 10), await bcrypt.hash('4821', 10)];
    await query(
      `INSERT INTO tenants (id, name, slug, subscription_status) VALUES ($1, 'Synthetic', $2, 'ACTIVE')`,
      [tenantId, slug],
    );
    for (const [name, role] of [
      ['admin', 'SUPER_ADMIN'],
      ['platform', 'WORKER'],
      ['manager', 'MANAGER'],
      ['worker', 'WORKER'],
    ] as const) {
      await query(
        `INSERT INTO users (id, tenant_id, email, password_hash, pin_hash, first_name, last_name, role)
         VALUES ($1, $2, $3, $4, $5, 'S', 'S', $6)`,
        [ids[name], tenantId, `${name}@example.invalid`, hash, pin, role],
      );
    }
    await query(`INSERT INTO platform_admins (user_id, role) VALUES ($1, 'PLATFORM_ADMIN')`, [
      ids.platform,
    ]);
  });

  afterAll(async () => {
    await query(`DELETE FROM platform_admins WHERE user_id = $1`, [ids.platform]);
    await query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    await app.close();
    process.env = env;
  });

  const http = () => request(app.getHttpServer());
  /** Every sign-in comes from its own address: the limit per address is tested elsewhere. */
  const login = (name: string, code?: string, pass = password) =>
    http()
      .post('/api/v1/auth/login')
      .set('X-Forwarded-For', `10.77.0.${(address += 1)}`)
      .send({ email: `${name}@example.invalid`, password: pass, tenantSlug: slug, code });
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const tokenOf = async (name: string, code?: string) =>
    (await login(name, code).expect(200)).body.data.accessToken as string;
  const post = (path: string, token: string, body: object) =>
    http().post(`/api/v1/auth/2fa/${path}`).set(bearer(token)).send(body);
  const status = async (token: string) =>
    (await http().get('/api/v1/auth/2fa').set(bearer(token)).expect(200)).body.data;
  const unlock = (id: string) =>
    query(`UPDATE users SET failed_login_attempts = 0, login_locked_until = NULL WHERE id = $1`, [
      id,
    ]);
  /** Forgets the last used step, so the test does not wait for the next code. */
  const nextWindow = (id: string) =>
    query(`UPDATE user_two_factor SET last_step = 0 WHERE user_id = $1`, [id]);

  async function enroll(name: keyof typeof ids) {
    const token = await tokenOf(name);
    const setup = (await post('setup', token, { password }).expect(200)).body.data;
    const secret = fromBase32(setup.secret);
    const code = () => totpCode(secret, Math.floor(Date.now() / 30_000));
    const enabled = await post('enable', token, { code: code() }).expect(200);
    return { token, setup, code, recovery: enabled.body.data.recoveryCodes as string[] };
  }

  it('is offered to privileged users only', async () => {
    expect(await status(await tokenOf('admin'))).toEqual({
      available: true,
      enabled: false,
      required: false,
      recoveryCodesLeft: 0,
    });
    expect(await status(await tokenOf('platform'))).toMatchObject({ available: true });
    const manager = await tokenOf('manager');
    expect(await status(manager)).toMatchObject({ available: false });
    await post('setup', manager, { password }).expect(403);
    await http().get('/api/v1/auth/2fa').expect(401);
  });

  it('goes through setup, sign-in, replay, recovery and switching off', async () => {
    const other = await tokenOf('admin');
    await post('setup', other, { password: 'wrong-password' }).expect(422);
    const { token, setup, code, recovery } = await enroll('admin');

    // Stored encrypted and hashed; an unconfirmed secret does not matter for sign-in.
    const [row] = await query(`SELECT * FROM user_two_factor WHERE user_id = $1`, [ids.admin]);
    expect(row.secret).not.toContain(setup.secret);
    expect(Buffer.from(row.secret, 'base64').includes(fromBase32(setup.secret))).toBe(false);
    expect(recovery).toHaveLength(10);
    expect(JSON.stringify(row)).not.toContain(recovery[0].replace(/-/g, ''));
    expect(setup.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);

    await http().get('/api/v1/auth/me').set(bearer(other)).expect(401); // the other session is closed
    await http().get('/api/v1/auth/me').set(bearer(token)).expect(200);
    await post('setup', token, { password }).expect(409); // a session cannot replace a working secret

    const asked = await login('admin').expect(401);
    expect(asked.body.code).toBe('TWO_FACTOR_REQUIRED');
    expect(asked.headers['set-cookie']).toBeUndefined();
    const wrongPassword = await login('admin', code(), 'wrong-password').expect(401);
    expect(wrongPassword.body.code).toBe('UNAUTHORIZED'); // says nothing about the second factor

    // The code that confirmed the setup is spent.
    expect((await login('admin', code()).expect(401)).body.code).toBe('TWO_FACTOR_INVALID');
    await nextWindow(ids.admin);
    const same = code();
    const both = await Promise.all([login('admin', same), login('admin', same)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 401]);

    await login('admin', recovery[0]).expect(200);
    await login('admin', recovery[0]).expect(401);
    expect(await status(token)).toMatchObject({ enabled: true, recoveryCodesLeft: 9 });

    await post('disable', token, { code: '000000' }).expect(422);
    await post('disable', token, {}).expect(400);
    await post('disable', token, { code: recovery[1].toLowerCase() }).expect(204);
    await login('admin').expect(200);

    const actions = await query(
      `SELECT action FROM admin_actions WHERE target_id = $1 ORDER BY created_at`,
      [ids.admin],
    );
    expect(actions.map((a: { action: string }) => a.action)).toEqual([
      'TWO_FACTOR_ENABLED',
      'TWO_FACTOR_RECOVERY_CODE_USED',
      'TWO_FACTOR_RECOVERY_CODE_USED',
      'TWO_FACTOR_DISABLED',
    ]);
  });

  it('locks the account after five wrong codes, and the password alone does not reset the count', async () => {
    const { token, code } = await enroll('admin');
    await nextWindow(ids.admin);
    for (let i = 0; i < 5; i += 1) {
      await login('admin', 'AAAA-AAAA-AAAA-AAAA').expect(401);
      if (i < 4) {
        expect((await login('admin').expect(401)).body.code).toBe('TWO_FACTOR_REQUIRED');
      }
    }
    expect((await login('admin', code()).expect(401)).body.code).toBe('UNAUTHORIZED');
    await post('disable', token, { code: code() }).expect(422); // the same lock
    await unlock(ids.admin);
    await login('admin', code()).expect(200);
    await query(`DELETE FROM user_two_factor WHERE user_id = $1`, [ids.admin]);
  });

  it('a damaged secret does not open, recovery codes still work', async () => {
    const { recovery, code } = await enroll('admin');
    await query(
      `UPDATE user_two_factor SET last_step = 0,
              secret = encode(set_byte(decode(secret, 'base64'), 30, 255 - get_byte(decode(secret, 'base64'), 30)), 'base64')
        WHERE user_id = $1`,
      [ids.admin],
    );
    expect((await login('admin', code()).expect(503)).body.code).toBe('TWO_FACTOR_KEY_MISMATCH');
    await login('admin', recovery[0]).expect(200);
    await query(`DELETE FROM user_two_factor WHERE user_id = $1`, [ids.admin]);
  });

  it('the operator reset removes one factor, closes the sessions and leaves an audit row', async () => {
    const { token } = await enroll('admin');
    const { token: other } = await enroll('platform');
    const reset = (org: string, email: string) =>
      runAsSystem(() => ds.transaction((m) => resetTwoFactor(m, org, email)));
    expect(await reset('another-org', 'admin@example.invalid')).toBe(false);
    expect(await reset(slug, 'manager@example.invalid')).toBe(false);
    await login('admin').expect(401);

    expect(await reset(slug, 'Admin@example.invalid')).toBe(true);
    await http().get('/api/v1/auth/me').set(bearer(token)).expect(401);
    await http().get('/api/v1/auth/me').set(bearer(other)).expect(200);
    await login('admin').expect(200);
    expect((await login('platform').expect(401)).body.code).toBe('TWO_FACTOR_REQUIRED');
    const audit = await query(
      `SELECT target_id FROM admin_actions WHERE tenant_id = $1 AND action = 'TWO_FACTOR_RESET_BY_OPERATOR'`,
      [tenantId],
    );
    expect(audit).toEqual([{ target_id: ids.admin }]);
    expect(await reset(slug, 'admin@example.invalid')).toBe(false);
    await query(`DELETE FROM user_two_factor WHERE user_id = $1`, [ids.platform]);
  });

  it('a PIN opens warehouse work but never platform administration', async () => {
    const pin = (name: string) =>
      http()
        .post('/api/v1/auth/mobile-pin')
        .send({ email: `${name}@example.invalid`, pin: '4821', tenantSlug: slug })
        .expect(200)
        .then((r) => r.body.data as { accessToken: string; refreshToken: string });
    const me = (token: string) => http().get('/api/v1/platform/me').set(bearer(token));

    const byPin = await pin('platform');
    await http().get('/api/v1/tasks/my').set(bearer(byPin.accessToken)).expect(200);
    await me(byPin.accessToken).expect(403);
    const refreshed = await http()
      .post('/api/v1/auth/refresh')
      .set(bearer(byPin.refreshToken))
      .expect(200);
    await me(refreshed.body.data.accessToken).expect(403);
    await me(await tokenOf('platform')).expect(200);
  });

  it('a new PIN ends the sessions opened with the old one and leaves the password ones', async () => {
    const byPin = (pin: string) =>
      http()
        .post('/api/v1/auth/mobile-pin')
        .set('X-Forwarded-For', `10.77.0.${(address += 1)}`)
        .send({ email: 'worker@example.invalid', pin, tenantSlug: slug });
    const opened = async () => (await byPin('4821').expect(200)).body.data;
    const mine = (token: string) => http().get('/api/v1/tasks/my').set(bearer(token));
    const refresh = (token: string) => http().post('/api/v1/auth/refresh').set(bearer(token));
    const pinOf = async (token: string) => {
      const { sid } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
      return (await query(`SELECT pin FROM user_sessions WHERE id = $1`, [sid]))[0].pin;
    };

    const [first, second] = [await opened(), await opened()];
    const byPassword = await tokenOf('worker');
    expect([await pinOf(first.accessToken), await pinOf(byPassword)]).toEqual([true, false]);
    // Sessions of the previous version: one says how it was opened at its next refresh, the other never did.
    await query(`UPDATE user_sessions SET pin = NULL WHERE user_id = $1 AND pin`, [ids.worker]);
    const renewed = (await refresh(first.refreshToken).expect(200)).body.data;
    expect(await pinOf(renewed.accessToken)).toBe(true);

    await http()
      .post(`/api/v1/employees/${ids.worker}/pin`)
      .set(bearer(await tokenOf('manager')))
      .send({ pin: '7305' })
      .expect((r) => expect(r.status).toBeLessThan(300));
    await mine(renewed.accessToken).expect(401);
    await mine(second.accessToken).expect(401);
    await refresh(renewed.refreshToken).expect(401);
    await mine(byPassword).expect(200);
    await byPin('4821').expect(401);
    await mine((await byPin('7305').expect(200)).body.data.accessToken).expect(200);
  });

  it('TWO_FACTOR_REQUIRED closes everything but auth/* to a privileged user without the factor', async () => {
    process.env.TWO_FACTOR_REQUIRED = 'true';
    try {
      const token = await tokenOf('admin');
      const refused = await http().get('/api/v1/warehouses').set(bearer(token)).expect(403);
      expect(refused.body.code).toBe('TWO_FACTOR_SETUP_REQUIRED');
      const platform = await tokenOf('platform');
      await http().get('/api/v1/platform/me').set(bearer(platform)).expect(403);
      expect(await status(token)).toMatchObject({ required: true, enabled: false });

      const { token: enrolled } = await enroll('admin');
      await http().get('/api/v1/warehouses').set(bearer(enrolled)).expect(200);

      for (const name of ['manager', 'worker']) {
        const plain = await tokenOf(name);
        await http().get('/api/v1/tasks/my').set(bearer(plain)).expect(200);
      }
    } finally {
      delete process.env.TWO_FACTOR_REQUIRED;
    }
  });
});
