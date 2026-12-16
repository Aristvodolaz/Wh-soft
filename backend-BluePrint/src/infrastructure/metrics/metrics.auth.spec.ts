import { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { randomBytes } from 'crypto';
import * as request from 'supertest';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { MetricsController } from './metrics.controller';
import { MetricsService } from './metrics.service';

// Generated per run: no token value is stored in the repository.
const TOKEN = randomBytes(24).toString('hex');

describe('GET /metrics monitoring credential', () => {
  let app: INestApplication;
  let previous: string | undefined;

  beforeAll(async () => {
    previous = process.env.METRICS_TOKEN;
    const moduleRef = await Test.createTestingModule({
      controllers: [MetricsController],
      providers: [MetricsService, { provide: APP_GUARD, useClass: JwtAuthGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    const metrics = moduleRef.get(MetricsService);
    metrics.registerGauge('wms_up', 'Process is serving requests');
    metrics.set('wms_up', {}, 1);
  });

  afterAll(async () => {
    await app.close();
    if (previous === undefined) delete process.env.METRICS_TOKEN;
    else process.env.METRICS_TOKEN = previous;
  });

  afterEach(() => {
    delete process.env.METRICS_TOKEN;
  });

  const http = () => request(app.getHttpServer());

  it('refuses a request with no token', async () => {
    process.env.METRICS_TOKEN = TOKEN;
    await http().get('/metrics').expect(401);
  });

  it('refuses a wrong token, including one of the same length', async () => {
    process.env.METRICS_TOKEN = TOKEN;
    await http().get('/metrics').set('Authorization', 'Bearer wrong').expect(401);
    const sameLength = 'x'.repeat(TOKEN.length);
    await http().get('/metrics').set('Authorization', `Bearer ${sameLength}`).expect(401);
  });

  it('refuses every request when METRICS_TOKEN is unset, even with a bearer token', async () => {
    delete process.env.METRICS_TOKEN;
    await http().get('/metrics').expect(401);
    await http().get('/metrics').set('Authorization', `Bearer ${TOKEN}`).expect(401);
  });

  it('refuses an empty METRICS_TOKEN', async () => {
    process.env.METRICS_TOKEN = '';
    await http().get('/metrics').set('Authorization', 'Bearer ').expect(401);
  });

  it('serves the Prometheus text with the correct token', async () => {
    process.env.METRICS_TOKEN = TOKEN;
    const res = await http().get('/metrics').set('Authorization', `Bearer ${TOKEN}`).expect(200);
    expect(res.headers['content-type']).toMatch(/text\/plain/);
    expect(res.text).toContain('wms_up 1');
    expect(res.text).not.toMatch(/tenant|password|secret|token/i);
  });
});
