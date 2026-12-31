import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/bootstrap';
import { REDIS_CLIENT } from '../src/infrastructure/redis/redis.constants';
import { assertTestDatabase } from '../src/infrastructure/database/seeds/seed-policy';

/** In-memory stand-in for the Redis calls made by ThrottlerRedisStorage and RedisHealthIndicator. */
function fakeRedis() {
  const counters = new Map<string, number>();
  return {
    disconnect: () => undefined,
    pipeline() {
      const ops: Array<() => unknown> = [];
      const chain = {
        incr(key: string) {
          ops.push(() => {
            const next = (counters.get(key) ?? 0) + 1;
            counters.set(key, next);
            return next;
          });
          return chain;
        },
        pttl() {
          ops.push(() => 60_000);
          return chain;
        },
        exec: async () => ops.map((op) => [null, op()]),
      };
      return chain;
    },
    pexpire: async () => 1,
    ping: async () => 'PONG',
  };
}

/**
 * Auth and public-route coverage on the real AppModule (real Postgres, real global JwtAuthGuard).
 * Only the Redis client is replaced, so the global ThrottlerGuard does not need a live Redis.
 * Redis-backed throttling is covered by test/auth.e2e-spec.ts.
 */
describe('Auth and public routes on AppModule (e2e, no Redis)', () => {
  let app: INestApplication;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    assertTestDatabase();
    const moduleFixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(REDIS_CLIENT)
      .useValue(fakeRedis())
      .compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('public routes', () => {
    it('GET /api/health/live is reachable without a token and returns only status', async () => {
      const res = await http().get('/api/health/live').expect(200);
      expect(res.body).toEqual({ status: 'ok' });
    });

    it('GET /api/health returns only status, with no infrastructure detail', async () => {
      const res = await http().get('/api/health');
      expect([200, 503]).toContain(res.status);
      if (res.status === 200) expect(res.body).toEqual({ status: 'ok' });
      // 503 uses the global error envelope; it must not name dependencies or their details.
      const body = JSON.stringify(res.body);
      expect(body).not.toMatch(/database|redis|memory_heap|details/);
    });

    it('POST /api/v1/auth/login with an empty body is 400, not 401', async () => {
      await http().post('/api/v1/auth/login').send({}).expect(400);
    });

    it('POST /api/v1/auth/mobile-pin with an empty body is 400, not 401', async () => {
      await http().post('/api/v1/auth/mobile-pin').send({}).expect(400);
    });

    it('POST /api/v1/auth/login with a wrong password for an unknown tenant is 401', async () => {
      await http()
        .post('/api/v1/auth/login')
        .send({
          email: 'nobody@nowhere.test',
          password: 'WrongPass123!',
          tenantSlug: 'no-such-tenant',
        })
        .expect(401);
    });
  });

  describe('protected by default', () => {
    it('GET /api/v1/tasks with no token is 401', async () => {
      await http().get('/api/v1/tasks').expect(401);
    });

    it('GET /api/v1/tasks with a forged token is 401', async () => {
      await http()
        .get('/api/v1/tasks')
        .set('Authorization', 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ4In0.bad')
        .expect(401);
    });

    it('POST /api/v1/auth/logout with no token is 401', async () => {
      await http().post('/api/v1/auth/logout').send({}).expect(401);
    });

    it('GET /api/v1/warehouses with no token is 401 (module controllers still enforce auth)', async () => {
      await http().get('/api/v1/warehouses').expect(401);
    });
  });

  describe('metrics', () => {
    it('GET /api/metrics with no monitoring token is refused', async () => {
      await http().get('/api/metrics').expect(401);
    });
  });
});
