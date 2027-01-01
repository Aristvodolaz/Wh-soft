import { INestApplication } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import * as request from 'supertest';
import { DataSource } from 'typeorm';
import { runAsSystem } from '../src/shared/database/tenant-context';
import { createE2eApp } from './create-e2e-app';

/** What the server does with a refresh that is late, doubled, lost on the way or crossed by a sign-out. */
describe('Session refresh (e2e)', () => {
  let app: INestApplication;
  let ds: DataSource;
  const tag = randomUUID().slice(0, 8);
  const password = `Synthetic-${tag}-Passw0rd!`;
  const [tenantId, userId] = [randomUUID(), randomUUID()];
  const query = (sql: string, params: unknown[] = []) => runAsSystem(() => ds.query(sql, params));
  const post = (path: string) => request(app.getHttpServer()).post(`/api/v1/auth/${path}`);
  let address = 0;
  interface Tokens {
    accessToken: string;
    refreshToken: string;
  }

  beforeAll(async () => {
    app = await createE2eApp();
    await app.listen(0);
    ds = app.get(DataSource);
    await query(
      `INSERT INTO tenants (id, name, slug, subscription_status) VALUES ($1, 'Synthetic session', $2, 'ACTIVE')`,
      [tenantId, `session-${tag}`],
    );
    await query(
      `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role)
       VALUES ($1, $2, 'user@example.invalid', $3, 'S', 'S', 'MANAGER')`,
      [userId, tenantId, await bcrypt.hash(password, 4)],
    );
  }, 60_000);

  afterAll(async () => {
    await query(`DELETE FROM tenants WHERE id = $1`, [tenantId]);
    await app.close();
  });

  const signIn = async (): Promise<Tokens> =>
    (
      await post('login')
        .set('X-Forwarded-For', `10.99.0.${(address += 1)}`)
        .send({ email: 'user@example.invalid', password, tenantSlug: `session-${tag}` })
        .expect(200)
    ).body.data;
  const refresh = (token: string) => post('refresh').set('Authorization', `Bearer ${token}`);
  const works = async ({ accessToken }: Tokens) =>
    (
      await request(app.getHttpServer())
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${accessToken}`)
    ).status === 200;

  it('two tabs at once: one wins, the other is told to wait, the session stays', async () => {
    const first = await signIn();
    const answers = await Promise.all([refresh(first.refreshToken), refresh(first.refreshToken)]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(answers.find((r) => r.status === 401)!.body.code).toBe('REFRESH_ROTATED');
    const won: Tokens = answers.find((r) => r.status === 200)!.body.data;
    expect(await works(won)).toBe(true);
    await refresh(won.refreshToken).expect(200);
  });

  it('a lost answer: the old token is refused at once, and five seconds later it closes only this session', async () => {
    const [lost, another] = [await signIn(), await signIn()];
    const unseen: Tokens = (await refresh(lost.refreshToken).expect(200)).body.data; // never reached the page
    expect((await refresh(lost.refreshToken).expect(401)).body.code).toBe('REFRESH_ROTATED');
    expect(await works(unseen)).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 5_300));
    expect((await refresh(lost.refreshToken).expect(401)).body.code).not.toBe('REFRESH_ROTATED');
    expect(await works(unseen)).toBe(false);
    await refresh(unseen.refreshToken).expect(401);
    expect(await works(another)).toBe(true);
  }, 20_000);

  it('a token two refreshes old closes the session without any grace', async () => {
    const first = await signIn();
    const second: Tokens = (await refresh(first.refreshToken).expect(200)).body.data;
    const third: Tokens = (await refresh(second.refreshToken).expect(200)).body.data;
    await refresh(first.refreshToken).expect(401);
    expect(await works(third)).toBe(false);
  });

  it('a sign-out during a refresh leaves no working token, whichever comes first', async () => {
    for (let i = 0; i < 8; i += 1) {
      const open = await signIn();
      const [renewed, out] = await Promise.all([
        refresh(open.refreshToken),
        post('logout').set('Authorization', `Bearer ${open.accessToken}`),
      ]);
      expect(out.status).toBe(200);
      expect(await works(open)).toBe(false);
      await refresh(open.refreshToken).expect(401);
      if (renewed.status === 200) {
        expect(await works(renewed.body.data)).toBe(false);
        await refresh(renewed.body.data.refreshToken).expect(401);
      }
    }
  }, 20_000);

  it('a dismissal ends the session although its refresh token is current', async () => {
    const open = await signIn();
    await query(`UPDATE users SET is_active = false WHERE id = $1`, [userId]);
    await refresh(open.refreshToken).expect(401);
    await query(`UPDATE users SET is_active = true WHERE id = $1`, [userId]);
    expect(await works(open)).toBe(false); // the refused refresh has closed it
  });
});
