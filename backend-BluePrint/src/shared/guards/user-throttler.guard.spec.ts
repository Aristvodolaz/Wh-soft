import { Controller, Get, INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import * as request from 'supertest';
import { configureApp } from '../../bootstrap';
import { UserThrottlerGuard } from './user-throttler.guard';

@Controller('ping')
class PingController {
  @Get() ping() {
    return 1;
  }
}

describe('UserThrottlerGuard', () => {
  const secret = 'unit-test-access-secret-0123456789abcdef';
  let app: INestApplication;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [ThrottlerModule.forRoot([{ ttl: 60_000, limit: 2 }])],
      controllers: [PingController],
      providers: [
        { provide: APP_GUARD, useClass: UserThrottlerGuard },
        { provide: ConfigService, useValue: { getOrThrow: () => secret } },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    configureApp(app);
    await app.init();
  });
  afterEach(() => app.close());

  const hit = async (headers: Record<string, string>) =>
    (await request(app.getHttpServer()).get('/api/v1/ping').set(headers)).status;
  const bearer = (sub: string, key = secret) => ({
    Authorization: `Bearer ${new JwtService({}).sign({ sub }, { secret: key })}`,
  });

  it('counts two users of one address apart', async () => {
    expect([await hit(bearer('a')), await hit(bearer('a')), await hit(bearer('a'))]).toEqual([
      200, 200, 429,
    ]);
    expect(await hit(bearer('b'))).toBe(200);
  });

  it('counts forged tokens by address, so they open no new counter', async () => {
    const other = 'x'.repeat(40);
    expect([
      await hit(bearer('a', other)),
      await hit(bearer('b', other)),
      await hit(bearer('c', other)),
    ]).toEqual([200, 200, 429]);
  });

  it('counts anonymous clients behind the local proxy by their own address', async () => {
    const from = (ip: string) => ({ 'X-Forwarded-For': ip });
    expect([
      await hit(from('10.0.0.1')),
      await hit(from('10.0.0.1')),
      await hit(from('10.0.0.1')),
    ]).toEqual([200, 200, 429]);
    expect(await hit(from('10.0.0.2'))).toBe(200);
  });
});
