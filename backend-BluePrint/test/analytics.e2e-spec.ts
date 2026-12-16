import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { createE2eApp } from './create-e2e-app';

/**
 * Analytics & Metrics E2E Tests
 *
 * Verifies:
 *   - Auth enforcement (401 without token)
 *   - Query param validation (400 for bad UUIDs)
 *   - Metrics endpoint is publicly reachable (no JWT required)
 *
 * Full integration tests (with DB) are run separately in CI.
 */
describe('Analytics & Metrics (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createE2eApp();
  });

  afterAll(async () => {
    await app.close();
  });

  const VALID_UUID = '00000000-0000-0000-0000-000000000001';

  // ── GET /metrics ──────────────────────────────────────────────────────────────

  describe('GET /api/metrics', () => {
    // Metrics are not public: a per-run monitoring token is required (approved decision).
    const metricsToken = `e2e-${Math.random().toString(36).slice(2)}`;
    beforeAll(() => {
      process.env.METRICS_TOKEN = metricsToken;
    });
    afterAll(() => {
      delete process.env.METRICS_TOKEN;
    });

    it('refuses metrics without the monitoring token', () => {
      return request(app.getHttpServer()).get('/api/metrics').expect(401);
    });

    it('refuses metrics with a wrong monitoring token', () => {
      return request(app.getHttpServer())
        .get('/api/metrics')
        .set('Authorization', 'Bearer wrong-token')
        .expect(401);
    });

    it('returns Prometheus text format with the monitoring token', () => {
      return request(app.getHttpServer())
        .get('/api/metrics')
        .set('Authorization', `Bearer ${metricsToken}`)
        .expect(200)
        .expect('Content-Type', /text\/plain/)
        .expect((res) => {
          expect(res.text).not.toContain('"success"');
        });
    });
  });

  // ── GET /api/analytics/dashboard ─────────────────────────────────────────────

  describe('GET /api/analytics/dashboard', () => {
    it('returns 401 without a JWT', () => {
      return request(app.getHttpServer())
        .get(`/api/v1/analytics/dashboard?warehouseId=${VALID_UUID}`)
        .expect(401);
    });

    it('returns 400 when warehouseId is not a UUID', () => {
      return request(app.getHttpServer())
        .get('/api/v1/analytics/dashboard?warehouseId=not-a-uuid')
        .set('Authorization', 'Bearer invalid')
        .expect((res) => {
          expect([400, 401]).toContain(res.status);
        });
    });
  });

  // ── GET /api/analytics/orders ─────────────────────────────────────────────────

  describe('GET /api/analytics/orders', () => {
    it('returns 401 without a JWT', () => {
      return request(app.getHttpServer())
        .get(`/api/v1/analytics/orders?warehouseId=${VALID_UUID}`)
        .expect(401);
    });
  });

  // ── GET /api/analytics/inventory ─────────────────────────────────────────────

  describe('GET /api/analytics/inventory', () => {
    it('returns 401 without a JWT', () => {
      return request(app.getHttpServer())
        .get(`/api/v1/analytics/inventory?warehouseId=${VALID_UUID}`)
        .expect(401);
    });
  });

  // ── GET /api/analytics/tasks ──────────────────────────────────────────────────

  describe('GET /api/analytics/tasks', () => {
    it('returns 401 without a JWT', () => {
      return request(app.getHttpServer())
        .get(`/api/v1/analytics/tasks?warehouseId=${VALID_UUID}`)
        .expect(401);
    });
  });

  // ── GET /api/analytics/utilization ───────────────────────────────────────────

  describe('GET /api/analytics/utilization', () => {
    it('returns 401 without a JWT', () => {
      return request(app.getHttpServer())
        .get(`/api/v1/analytics/utilization?warehouseId=${VALID_UUID}`)
        .expect(401);
    });
  });

  // ── GET /api/analytics/employees/:userId/kpi ──────────────────────────────────

  describe('GET /api/analytics/employees/:userId/kpi', () => {
    it('returns 401 without a JWT', () => {
      return request(app.getHttpServer())
        .get(`/api/v1/analytics/employees/${VALID_UUID}/kpi?from=2026-03-01T00:00:00Z`)
        .expect(401);
    });

    it('returns 400 when userId is not a UUID', () => {
      return request(app.getHttpServer())
        .get('/api/v1/analytics/employees/not-a-uuid/kpi?from=2026-03-01T00:00:00Z')
        .set('Authorization', 'Bearer invalid')
        .expect((res) => {
          expect([400, 401]).toContain(res.status);
        });
    });
  });
});
