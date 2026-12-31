import { INestApplication } from '@nestjs/common';
import * as request from 'supertest';
import { createE2eApp } from './create-e2e-app';

describe('WMS Platform API (e2e)', () => {
  let app: INestApplication;

  beforeAll(async () => {
    app = await createE2eApp();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('Health Check', () => {
    it('GET /api/health should return 200', () => {
      return request(app.getHttpServer())
        .get('/api/health')
        .expect(200)
        .expect((res) => {
          expect(res.body).toHaveProperty('status');
        });
    });
  });

  describe('Not Found', () => {
    it('GET /api/unknown should return 404', () => {
      return request(app.getHttpServer()).get('/api/v1/unknown-route').expect(404);
    });
  });
});
