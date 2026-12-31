import {
  Body,
  Controller,
  Get,
  INestApplication,
  Post,
  UseGuards,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { IsNotEmpty, IsString } from 'class-validator';
import * as request from 'supertest';
import { Roles } from '../../../../shared/decorators/roles.decorator';
import { JwtAuthGuard } from '../../../../shared/guards/jwt-auth.guard';
import { RolesGuard } from '../../../../shared/guards/roles.guard';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { Role } from '../../../../shared/types/role.enum';
import { AuthService } from '../../application/services/auth.service';
import { LocalStrategy } from '../../application/strategies/local.strategy';
import { MobilePinStrategy } from '../../application/strategies/mobile-pin.strategy';
import { JwtRefreshStrategy } from '../../application/strategies/jwt-refresh.strategy';
import { JwtStrategy } from '../../application/strategies/jwt.strategy';
import { SessionRepository } from '../../infrastructure/repositories/session.repository';
import { AuthController } from './auth.controller';

/**
 * HTTP-level auth semantics, without a database.
 * Services and repositories are stubs; the guards, strategies, ValidationPipe and
 * route metadata are the real ones. Covers the approved matrix:
 *   login/PIN: 400 for empty, missing or malformed input; 401 for bad credentials or PIN.
 *   protected routes: 401 for missing, forged or expired token; 403 for wrong role;
 *   400 for an invalid payload from an authorised user.
 */

const ACCESS_SECRET = 'unit-test-access-secret-0123456789abcdef';
const REFRESH_SECRET = 'unit-test-refresh-secret-0123456789abcdef';
const ACTIVE_USER = {
  id: 'user-1',
  tenantId: 'tenant-1',
  email: 'worker@acme.com',
  role: Role.WAREHOUSE_ADMIN,
  isActive: true,
};

class CreateItemDto {
  @IsString()
  @IsNotEmpty()
  name: string;
}

@Controller('probe')
class ProbeController {
  /** A route added later with no decorators: must be protected by default. */
  @Get('unannotated')
  unannotated() {
    return { ok: true };
  }

  @Post('items')
  @UseGuards(AuthGuard('jwt'), RolesGuard)
  @Roles(Role.WAREHOUSE_ADMIN)
  createItem(@Body() _dto: CreateItemDto) {
    return { ok: true };
  }
}

describe('Auth HTTP semantics (approved matrix)', () => {
  let app: INestApplication;
  const jwt = new JwtService({});
  const authService = {
    validateUser: jest.fn(),
    validatePin: jest.fn(),
    login: jest.fn(),
    refresh: jest.fn(),
    logout: jest.fn(),
  };
  const sessions = { findOpenAccess: jest.fn() };

  const accessToken = (overrides: Record<string, unknown> = {}) =>
    jwt.sign(
      {
        sub: 'user-1',
        email: 'worker@acme.com',
        tenantId: 'tenant-1',
        role: 'WAREHOUSE_ADMIN',
        sid: 'sid-1',
        typ: 'access',
        ...overrides,
      },
      { secret: ACCESS_SECRET },
    );

  beforeAll(async () => {
    const config = {
      get: (key: string) =>
        ({ 'jwt.secret': ACCESS_SECRET, 'jwt.refreshSecret': REFRESH_SECRET })[key],
      getOrThrow: () => ACCESS_SECRET,
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController, ProbeController],
      providers: [
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: ConfigService, useValue: config },
        { provide: AuthService, useValue: authService },
        { provide: SessionRepository, useValue: sessions },
        LocalStrategy,
        MobilePinStrategy,
        JwtRefreshStrategy,
        JwtStrategy,
      ],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    jest.clearAllMocks();
    sessions.findOpenAccess.mockResolvedValue(ACTIVE_USER);
  });

  const tokens = {
    accessToken: 'a.b.c',
    refreshToken: 'd.e.f',
    role: Role.WORKER,
    expiresIn: 3600,
  };

  describe('POST /auth/login', () => {
    const http = () => request(app.getHttpServer());

    it('returns 400 for an empty body (not 401)', async () => {
      await http().post('/auth/login').send({}).expect(400);
    });

    it('returns 400 when the password is missing', async () => {
      await http()
        .post('/auth/login')
        .send({ email: 'a@acme.com', tenantSlug: 'acme' })
        .expect(400);
    });

    it('returns 400 for a malformed structure (object where a string is expected)', async () => {
      await http()
        .post('/auth/login')
        .send({ email: { $ne: null }, password: 'SecurePass123!', tenantSlug: 'acme' })
        .expect(400);
      expect(authService.validateUser).not.toHaveBeenCalled();
    });

    it('returns 401 for invalid credentials', async () => {
      authService.validateUser.mockRejectedValueOnce(
        AppException.unauthorized('Invalid credentials'),
      );
      await http()
        .post('/auth/login')
        .send({ email: 'a@acme.com', password: 'WrongPass123!', tenantSlug: 'acme' })
        .expect(401);
    });

    it('returns 200 with a token pair for valid credentials', async () => {
      authService.validateUser.mockResolvedValueOnce(ACTIVE_USER);
      authService.login.mockResolvedValueOnce(tokens);
      const res = await http()
        .post('/auth/login')
        .send({ email: 'a@acme.com', password: 'SecurePass123!', tenantSlug: 'acme' })
        .expect(200);
      expect(res.body.accessToken).toBe('a.b.c');
    });
  });

  describe('POST /auth/mobile-pin', () => {
    const http = () => request(app.getHttpServer());

    it('returns 400 for an empty body (not 401)', async () => {
      await http().post('/auth/mobile-pin').send({}).expect(400);
    });

    it('returns 401 for a wrong PIN', async () => {
      authService.validatePin.mockRejectedValueOnce(
        AppException.unauthorized('Invalid credentials'),
      );
      await http()
        .post('/auth/mobile-pin')
        .send({ email: 'worker@acme.com', pin: '9999', tenantSlug: 'acme' })
        .expect(401);
    });

    it('returns 200 with a token pair for a correct PIN', async () => {
      authService.validatePin.mockResolvedValueOnce({ ...ACTIVE_USER, role: Role.WORKER });
      authService.login.mockResolvedValueOnce(tokens);
      await http()
        .post('/auth/mobile-pin')
        .send({ email: 'worker@acme.com', pin: '1234', tenantSlug: 'acme' })
        .expect(200);
    });
  });

  describe('POST /auth/refresh', () => {
    const http = () => request(app.getHttpServer());

    it('returns 401 with no refresh token', async () => {
      await http().post('/auth/refresh').send({}).expect(401);
    });

    it('returns 401 when an access token is presented as a refresh token', async () => {
      await http()
        .post('/auth/refresh')
        .set('Authorization', `Bearer ${accessToken()}`)
        .expect(401);
    });

    it('returns 200 for a valid refresh token', async () => {
      const refreshToken = jwt.sign(
        { sub: 'user-1', tenantId: 'tenant-1', sid: 'sid-1', typ: 'refresh', jti: 'j-1' },
        { secret: REFRESH_SECRET },
      );
      authService.refresh.mockResolvedValueOnce(tokens);
      await http().post('/auth/refresh').set('Authorization', `Bearer ${refreshToken}`).expect(200);
    });
  });

  describe('POST /auth/logout', () => {
    it('returns 401 without an access token (logout is authenticated)', async () => {
      await request(app.getHttpServer()).post('/auth/logout').send({}).expect(401);
    });
  });

  describe('web cookie session (R-02)', () => {
    const http = () => request(app.getHttpServer());
    const ORIGIN = 'http://localhost:3000';
    const savedCors = process.env.APP_CORS_ORIGIN;
    const refreshJwt = (jti = 'j-1') =>
      jwt.sign(
        { sub: 'user-1', tenantId: 'tenant-1', sid: 'sid-1', typ: 'refresh', jti },
        { secret: REFRESH_SECRET, expiresIn: '7d' },
      );
    const rotated = () => ({ ...tokens, refreshToken: refreshJwt('j-2') });
    const setCookie = (res: request.Response, name = 'wms_refresh'): string => {
      const raw = res.headers['set-cookie'] as unknown as string[] | undefined;
      return (raw ?? []).find((c) => c.startsWith(`${name}=`)) ?? '';
    };

    beforeAll(() => {
      process.env.APP_CORS_ORIGIN = `${ORIGIN},http://localhost:3040`;
    });
    afterAll(() => {
      if (savedCors === undefined) delete process.env.APP_CORS_ORIGIN;
      else process.env.APP_CORS_ORIGIN = savedCors;
    });

    it('login from web sets an HttpOnly Strict cookie on /api/v1/auth and keeps the refresh token out of JSON', async () => {
      authService.validateUser.mockResolvedValueOnce(ACTIVE_USER);
      authService.login.mockResolvedValueOnce(rotated());
      const res = await http()
        .post('/auth/login')
        .set('X-Client', 'web')
        .send({ email: 'a@acme.com', password: 'SecurePass123!', tenantSlug: 'acme' })
        .expect(200);
      const cookie = setCookie(res);
      expect(cookie).toContain(`wms_refresh=${rotated().refreshToken}`);
      expect(cookie).toMatch(/HttpOnly/i);
      expect(cookie).toMatch(/SameSite=Strict/i);
      expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
      expect(cookie).toMatch(/Max-Age=\d+/);
      expect(cookie).not.toMatch(/Secure/i); // not production
      const mark = setCookie(res, 'wms_refresh_at');
      expect(mark).toMatch(/^wms_refresh_at=\d+; Max-Age=\d+; Path=\/; .*SameSite=Strict/); // a time, nothing else
      expect(mark).not.toMatch(/HttpOnly/i);
      expect(res.body.accessToken).toBe('a.b.c');
      expect(res.body.refreshToken).toBeUndefined();
    });

    it('marks the cookie Secure in production', async () => {
      const saved = process.env.NODE_ENV;
      process.env.NODE_ENV = 'production';
      try {
        authService.validateUser.mockResolvedValueOnce(ACTIVE_USER);
        authService.login.mockResolvedValueOnce(rotated());
        const res = await http()
          .post('/auth/login')
          .set('X-Client', 'web')
          .send({ email: 'a@acme.com', password: 'SecurePass123!', tenantSlug: 'acme' })
          .expect(200);
        expect(setCookie(res)).toMatch(/Secure/);
      } finally {
        process.env.NODE_ENV = saved;
      }
    });

    it('Android login and PIN login keep the token pair in JSON and set no cookie', async () => {
      authService.validateUser.mockResolvedValueOnce(ACTIVE_USER);
      authService.login.mockResolvedValueOnce(tokens);
      const login = await http()
        .post('/auth/login')
        .send({ email: 'a@acme.com', password: 'SecurePass123!', tenantSlug: 'acme' })
        .expect(200);
      expect(login.body.refreshToken).toBe('d.e.f');
      expect(setCookie(login)).toBe('');

      authService.validatePin.mockResolvedValueOnce({ ...ACTIVE_USER, role: Role.WORKER });
      authService.login.mockResolvedValueOnce(tokens);
      const pin = await http()
        .post('/auth/mobile-pin')
        .send({ email: 'worker@acme.com', pin: '1234', tenantSlug: 'acme' })
        .expect(200);
      expect(pin.body.refreshToken).toBe('d.e.f');
      expect(setCookie(pin)).toBe('');
    });

    it('Android refresh by Bearer is unchanged: rotated pair in JSON, no cookie, no CSRF check', async () => {
      const token = refreshJwt();
      authService.refresh.mockResolvedValueOnce(tokens);
      const res = await http()
        .post('/auth/refresh')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(authService.refresh).toHaveBeenCalledWith(token);
      expect(res.body.refreshToken).toBe('d.e.f');
      expect(setCookie(res)).toBe('');
    });

    it('web refresh reads the cookie, rotates it and returns only the access token', async () => {
      const token = refreshJwt();
      authService.refresh.mockResolvedValueOnce(rotated());
      const res = await http()
        .post('/auth/refresh')
        .set('Cookie', `other=1; wms_refresh=${token}`)
        .set('X-Client', 'web')
        .set('Origin', ORIGIN)
        .expect(200);
      expect(authService.refresh).toHaveBeenCalledWith(token);
      expect(setCookie(res)).toContain(`wms_refresh=${rotated().refreshToken}`);
      expect(res.body.refreshToken).toBeUndefined();
      expect(res.body.accessToken).toBe('a.b.c');
    });

    it('web refresh accepts an allowed Referer when Origin is absent', async () => {
      authService.refresh.mockResolvedValueOnce(rotated());
      await http()
        .post('/auth/refresh')
        .set('Cookie', `wms_refresh=${refreshJwt()}`)
        .set('X-Client', 'web')
        .set('Referer', `${ORIGIN}/dashboard`)
        .expect(200);
    });

    it.each([
      ['no X-Client header', { Origin: ORIGIN }],
      ['a foreign Origin', { Origin: 'https://evil.example', 'X-Client': 'web' }],
      ['a foreign Referer', { Referer: 'https://evil.example/x', 'X-Client': 'web' }],
      ['no Origin or Referer', { 'X-Client': 'web' }],
    ])('web refresh with the cookie and %s is refused with 403', async (_label, headers) => {
      await http()
        .post('/auth/refresh')
        .set('Cookie', `wms_refresh=${refreshJwt()}`)
        .set(headers as Record<string, string>)
        .expect(403);
      expect(authService.refresh).not.toHaveBeenCalled();
    });

    it('a lost rotation race is a 401 and does not clear the cookie', async () => {
      authService.refresh.mockRejectedValueOnce(
        AppException.unauthorized('Refresh already rotated'),
      );
      const res = await http()
        .post('/auth/refresh')
        .set('Cookie', `wms_refresh=${refreshJwt()}`)
        .set('X-Client', 'web')
        .set('Origin', ORIGIN)
        .expect(401);
      expect(setCookie(res)).toBe('');
    });

    it('web logout by cookie alone revokes the session and clears the cookie with Max-Age=0', async () => {
      authService.logout.mockResolvedValueOnce(undefined);
      const res = await http()
        .post('/auth/logout')
        .set('Cookie', `wms_refresh=${refreshJwt()}`)
        .set('X-Client', 'web')
        .set('Origin', ORIGIN)
        .expect(200);
      expect(authService.logout).toHaveBeenCalledWith('sid-1', 'user-1');
      const cookie = setCookie(res);
      expect(cookie).toMatch(/^wms_refresh=;/);
      expect(cookie).toMatch(/Max-Age=0/);
      expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
      expect(setCookie(res, 'wms_refresh_at')).toMatch(/^wms_refresh_at=; Max-Age=0; Path=\/;/);
    });

    it('web logout with the cookie from a foreign Origin is refused with 403', async () => {
      await http()
        .post('/auth/logout')
        .set('Cookie', `wms_refresh=${refreshJwt()}`)
        .set('Authorization', `Bearer ${accessToken()}`)
        .set('X-Client', 'web')
        .set('Origin', 'https://evil.example')
        .expect(403);
      expect(authService.logout).not.toHaveBeenCalled();
    });

    it('Android logout by Bearer access token still works and sets no cookie', async () => {
      authService.logout.mockResolvedValueOnce(undefined);
      const res = await http()
        .post('/auth/logout')
        .set('Authorization', `Bearer ${accessToken()}`)
        .expect(200);
      expect(authService.logout).toHaveBeenCalledWith('sid-1', 'user-1');
      expect(setCookie(res)).toBe('');
    });
  });

  describe('protected routes (deny by default)', () => {
    const http = () => request(app.getHttpServer());

    it('returns 401 for a new unannotated route with no token', async () => {
      await http().get('/probe/unannotated').expect(401);
    });

    it('returns 401 for a forged token', async () => {
      const forged = new JwtService({ secret: 'attacker-secret-0123456789abcdef' }).sign({
        sub: 'user-1',
        tenantId: 'tenant-1',
        sid: 'sid-1',
      });
      await http().get('/probe/unannotated').set('Authorization', `Bearer ${forged}`).expect(401);
    });

    it('returns 401 for an expired token', async () => {
      const expired = accessToken({ exp: Math.floor(Date.now() / 1000) - 60 });
      await http().get('/probe/unannotated').set('Authorization', `Bearer ${expired}`).expect(401);
    });

    it('returns 200 for a valid token on an unannotated route', async () => {
      await http()
        .get('/probe/unannotated')
        .set('Authorization', `Bearer ${accessToken()}`)
        .expect(200);
    });

    it('returns 403 when the authenticated user lacks the required role', async () => {
      sessions.findOpenAccess.mockResolvedValue({ ...ACTIVE_USER, role: Role.WORKER });
      await http()
        .post('/probe/items')
        .set('Authorization', `Bearer ${accessToken({ role: 'WORKER' })}`)
        .send({ name: 'bolt' })
        .expect(403);
    });

    it('returns 400 for an invalid payload from an authorised user', async () => {
      await http()
        .post('/probe/items')
        .set('Authorization', `Bearer ${accessToken()}`)
        .send({})
        .expect(400);
    });
  });
});
