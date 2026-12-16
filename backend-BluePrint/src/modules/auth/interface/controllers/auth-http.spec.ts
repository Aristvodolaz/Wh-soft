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
import { TenantRepository } from '../../infrastructure/repositories/tenant.repository';
import { UserRepository } from '../../infrastructure/repositories/user.repository';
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
  const users = { findById: jest.fn() };
  const tenants = { findActiveById: jest.fn() };
  const sessions = { findById: jest.fn() };

  const accessToken = (overrides: Record<string, unknown> = {}) =>
    jwt.sign(
      { sub: 'user-1', email: 'worker@acme.com', tenantId: 'tenant-1', role: 'WAREHOUSE_ADMIN', sid: 'sid-1', typ: 'access', ...overrides },
      { secret: ACCESS_SECRET },
    );

  beforeAll(async () => {
    const config = {
      get: (key: string) =>
        ({ 'jwt.secret': ACCESS_SECRET, 'jwt.refreshSecret': REFRESH_SECRET })[key],
    };
    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController, ProbeController],
      providers: [
        { provide: APP_GUARD, useClass: JwtAuthGuard },
        { provide: ConfigService, useValue: config },
        { provide: AuthService, useValue: authService },
        { provide: UserRepository, useValue: users },
        { provide: TenantRepository, useValue: tenants },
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
    users.findById.mockResolvedValue(ACTIVE_USER);
    tenants.findActiveById.mockResolvedValue({ id: 'tenant-1' });
    sessions.findById.mockResolvedValue({
      id: 'sid-1',
      userId: 'user-1',
      revokedAt: null,
      expiresAt: new Date(Date.now() + 3_600_000),
    });
  });

  const tokens = { accessToken: 'a.b.c', refreshToken: 'd.e.f', role: Role.WORKER, expiresIn: 3600 };

  describe('POST /auth/login', () => {
    const http = () => request(app.getHttpServer());

    it('returns 400 for an empty body (not 401)', async () => {
      await http().post('/auth/login').send({}).expect(400);
    });

    it('returns 400 when the password is missing', async () => {
      await http().post('/auth/login').send({ email: 'a@acme.com', tenantSlug: 'acme' }).expect(400);
    });

    it('returns 400 for a malformed structure (object where a string is expected)', async () => {
      await http()
        .post('/auth/login')
        .send({ email: { $ne: null }, password: 'SecurePass123!', tenantSlug: 'acme' })
        .expect(400);
      expect(authService.validateUser).not.toHaveBeenCalled();
    });

    it('returns 401 for invalid credentials', async () => {
      authService.validateUser.mockRejectedValueOnce(AppException.unauthorized('Invalid credentials'));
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
      authService.validatePin.mockRejectedValueOnce(AppException.unauthorized('Invalid credentials'));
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
      await http().post('/auth/refresh').set('Authorization', `Bearer ${accessToken()}`).expect(401);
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
      // Persistent mock: the global and the route-level guard both load the user.
      users.findById.mockResolvedValue({ ...ACTIVE_USER, role: Role.WORKER });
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
