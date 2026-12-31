import {
  Controller,
  Get,
  INestApplication,
  UnauthorizedException,
  ExecutionContext,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import * as passport from 'passport';
import { ExtractJwt, Strategy as JwtPassportStrategy } from 'passport-jwt';
import * as request from 'supertest';
import { Public } from '../decorators/public.decorator';
import { JwtAuthGuard } from './jwt-auth.guard';

const SECRET = 'unit-test-secret-not-a-credential';

/** Same passport strategy name the app uses. Verifies the signature only. */
passport.use(
  'jwt',
  new JwtPassportStrategy(
    { jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(), secretOrKey: SECRET },
    (payload, done) => done(null, payload),
  ),
);

@Controller('probe')
class ProbeController {
  @Get('open')
  unannotated() {
    return { ok: true };
  }

  @Public()
  @Get('public')
  publicRoute() {
    return { ok: true };
  }
}

describe('JwtAuthGuard (deny by default)', () => {
  const jwt = new JwtService({ secret: SECRET });
  let app: INestApplication;

  beforeAll(async () => {
    // Registered globally here so this test proves the guard's behaviour in isolation.
    // AppModule registration is checked in app-guards.spec.ts.
    const moduleRef = await Test.createTestingModule({
      controllers: [ProbeController],
      providers: [{ provide: APP_GUARD, useClass: JwtAuthGuard }],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('rejects an unannotated route with no token', async () => {
    await request(app.getHttpServer()).get('/probe/open').expect(401);
  });

  it('rejects an unannotated route with a forged token', async () => {
    const forged = new JwtService({ secret: 'attacker-secret' }).sign({ sub: 'x', tenantId: 'y' });
    await request(app.getHttpServer())
      .get('/probe/open')
      .set('Authorization', `Bearer ${forged}`)
      .expect(401);
  });

  it('allows an unannotated route with a valid token', async () => {
    const token = jwt.sign({ sub: 'user', tenantId: 'tenant', role: 'WORKER' });
    await request(app.getHttpServer())
      .get('/probe/open')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
  });

  it('allows an explicitly @Public route without a token', async () => {
    await request(app.getHttpServer()).get('/probe/public').expect(200);
  });
});

describe('JwtAuthGuard.handleRequest', () => {
  const guard = new JwtAuthGuard(new Reflector());

  it('throws when passport produced no user', () => {
    expect(() => guard.handleRequest(null as unknown as Error, false as never)).toThrow(
      UnauthorizedException,
    );
  });

  it('returns the user when present', () => {
    expect(guard.handleRequest(null as unknown as Error, { sub: 'u' } as never)).toEqual({
      sub: 'u',
    });
  });

  it('skips passport for @Public handlers', async () => {
    class Host {
      @Public()
      handler() {
        return undefined;
      }
    }
    const ctx = {
      getHandler: () => Host.prototype.handler,
      getClass: () => Host,
      switchToHttp: () => ({ getRequest: () => ({}) }),
    } as unknown as ExecutionContext;
    expect(guard.canActivate(ctx)).toBe(true);
  });
});
