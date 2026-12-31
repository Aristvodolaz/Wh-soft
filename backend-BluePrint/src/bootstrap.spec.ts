import { Controller, Get, Module, VERSION_NEUTRAL } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import * as request from 'supertest';
import { configureApp } from './bootstrap';

@Controller({ path: 'health', version: VERSION_NEUTRAL })
class ProbeController {
  @Get()
  check(): { status: string } {
    return { status: 'ok' };
  }

  @Get('live')
  live(): { status: string } {
    return { status: 'ok' };
  }
}

@Controller({ path: 'metrics', version: VERSION_NEUTRAL })
class MetricsProbeController {
  @Get()
  scrape(): string {
    return 'wms_up 1\n';
  }
}

@Controller('ping')
class PingController {
  @Get()
  ping(): { ok: boolean } {
    return { ok: true };
  }
}

@Module({ controllers: [ProbeController, MetricsProbeController, PingController] })
class ProbeModule {}

describe('configureApp', () => {
  it('refuses wildcard and HTTP CORS in production', async () => {
    const previousEnv = process.env.APP_ENV;
    const previousCors = process.env.APP_CORS_ORIGIN;
    const app = await NestFactory.create(ProbeModule, { logger: false, abortOnError: false });
    try {
      process.env.APP_ENV = 'production';
      for (const origin of ['*', 'http://example.com', '']) {
        process.env.APP_CORS_ORIGIN = origin;
        expect(() => configureApp(app)).toThrow('Production APP_CORS_ORIGIN');
      }
      process.env.APP_CORS_ORIGIN = 'https://example.com';
      expect(() => configureApp(app)).not.toThrow();
    } finally {
      await app.close();
      if (previousEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = previousEnv;
      if (previousCors === undefined) delete process.env.APP_CORS_ORIGIN;
      else process.env.APP_CORS_ORIGIN = previousCors;
    }
  });

  it('serves neutral health, versioned API and the web origin', async () => {
    const previousEnv = process.env.APP_ENV;
    const previousCors = process.env.APP_CORS_ORIGIN;
    process.env.APP_ENV = 'test';
    process.env.APP_CORS_ORIGIN = 'http://localhost:3040,http://localhost:3000';
    const app = await NestFactory.create(ProbeModule, { logger: false, abortOnError: false });
    configureApp(app);
    await app.init();

    try {
      const health = await request(app.getHttpServer()).get('/api/health').expect(200);
      expect(health.body).toEqual({ status: 'ok' });
      const live = await request(app.getHttpServer()).get('/api/health/live').expect(200);
      expect(live.body).toEqual({ status: 'ok' });

      const metrics = await request(app.getHttpServer()).get('/api/metrics').expect(200);
      expect(metrics.text).toBe('wms_up 1\n');
      expect(metrics.text).not.toContain('"success"');

      const ping = await request(app.getHttpServer()).get('/api/v1/ping').expect(200);
      expect(ping.body.data).toEqual({ ok: true });

      const allowed = await request(app.getHttpServer())
        .options('/api/v1/ping')
        .set('Origin', 'http://localhost:3040')
        .set('Access-Control-Request-Method', 'GET');
      expect(allowed.headers['access-control-allow-origin']).toBe('http://localhost:3040');

      const denied = await request(app.getHttpServer())
        .options('/api/v1/ping')
        .set('Origin', 'http://localhost:3001')
        .set('Access-Control-Request-Method', 'GET');
      expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    } finally {
      await app.close();
      if (previousEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = previousEnv;
      if (previousCors === undefined) delete process.env.APP_CORS_ORIGIN;
      else process.env.APP_CORS_ORIGIN = previousCors;
    }
  }, 20_000);
});
