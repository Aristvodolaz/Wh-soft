import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import * as bcrypt from 'bcryptjs';
import { AppException } from '../../../../../shared/exceptions/app.exception';
import { Role } from '../../../../../shared/types/role.enum';
import { Tenant, TenantPlan } from '../../../domain/entities/tenant.entity';
import { User } from '../../../domain/entities/user.entity';
import { SessionRepository } from '../../../infrastructure/repositories/session.repository';
import { TenantRepository } from '../../../infrastructure/repositories/tenant.repository';
import { UserRepository } from '../../../infrastructure/repositories/user.repository';
import { AuthService } from '../auth.service';
import { digestRefreshToken } from '../session-policy';
import { TwoFactorService } from '../two-factor.service';

// ── helpers ──────────────────────────────────────────────────────────────────

const makeTenant = (overrides: Partial<Tenant> = {}): Tenant =>
  Object.assign(new Tenant(), {
    id: 'tenant-uuid',
    slug: 'acme',
    name: 'Acme Warehouses',
    plan: TenantPlan.STARTER,
    isActive: true,
    ...overrides,
  });

const makeUser = (overrides: Partial<User> = {}): User =>
  Object.assign(new User(), {
    id: 'user-uuid',
    tenantId: 'tenant-uuid',
    email: 'admin@acme.com',
    passwordHash: bcrypt.hashSync('correct-password', 10),
    pinHash: null,
    role: Role.WAREHOUSE_ADMIN,
    isActive: true,
    firstName: 'Jane',
    lastName: 'Doe',
    refreshTokenHash: null,
    ...overrides,
  });

type SessionRow = {
  id: string;
  userId: string;
  tenantId: string;
  refreshHash: string;
  previousRefreshHash: string | null;
  expiresAt: Date;
  rotatedAt: Date | null;
  revokedAt: Date | null;
};

function createMemorySessions() {
  const rows = new Map<string, SessionRow>();
  return {
    rows,
    create: jest.fn(
      async (input: Omit<SessionRow, 'previousRefreshHash' | 'rotatedAt' | 'revokedAt'>) => {
        rows.set(input.id, {
          ...input,
          previousRefreshHash: null,
          rotatedAt: null,
          revokedAt: null,
        });
      },
    ),
    findById: jest.fn(async (id: string) => rows.get(id) ?? null),
    rotate: jest.fn(async (id: string, oldHash: string, newHash: string, expiresAt: Date) => {
      const row = rows.get(id);
      if (
        !row ||
        row.revokedAt ||
        row.refreshHash !== oldHash ||
        row.expiresAt.getTime() <= Date.now()
      ) {
        return false;
      }
      row.previousRefreshHash = row.refreshHash;
      row.refreshHash = newHash;
      row.expiresAt = expiresAt;
      row.rotatedAt = new Date();
      return true;
    }),
    revoke: jest.fn(async (id: string) => {
      const row = rows.get(id);
      if (row) row.revokedAt = new Date();
    }),
  };
}

// ── test suite ────────────────────────────────────────────────────────────────

describe('AuthService', () => {
  let service: AuthService;
  let userRepository: jest.Mocked<UserRepository>;
  let tenantRepository: jest.Mocked<TenantRepository>;
  let jwtService: jest.Mocked<JwtService>;
  let configService: jest.Mocked<ConfigService>;
  const twoFactor = { check: jest.fn() };
  let sessions: {
    rows: Map<
      string,
      {
        id: string;
        userId: string;
        tenantId: string;
        refreshHash: string;
        previousRefreshHash: string | null;
        expiresAt: Date;
        rotatedAt: Date | null;
        revokedAt: Date | null;
      }
    >;
    create: jest.Mock;
    findById: jest.Mock;
    rotate: jest.Mock;
    revoke: jest.Mock;
  };

  beforeEach(async () => {
    twoFactor.check.mockReset().mockResolvedValue('off');
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: TwoFactorService, useValue: twoFactor },
        {
          provide: UserRepository,
          useValue: {
            findByEmail: jest.fn(),
            findById: jest.fn(),
            updateLastLogin: jest.fn().mockResolvedValue(undefined),
            updateRefreshTokenHash: jest.fn().mockResolvedValue(undefined),
            clearLoginAttempts: jest.fn().mockResolvedValue(undefined),
            recordLoginFailure: jest.fn().mockResolvedValue(undefined),
          },
        },
        {
          provide: TenantRepository,
          useValue: {
            findBySlug: jest.fn(),
            findActiveById: jest.fn(),
          },
        },
        {
          provide: SessionRepository,
          useValue: (sessions = createMemorySessions()),
        },
        {
          provide: JwtService,
          useValue: {
            signAsync: jest.fn().mockResolvedValue('mock-token'),
            verify: jest.fn(),
          },
        },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'jwt.refreshSecret') return 'test-refresh-secret';
              return {
                secret: 'test-secret',
                expiresIn: '1h',
                refreshSecret: 'test-refresh-secret',
                refreshExpiresIn: '7d',
                mobilePinExpiresIn: '12h',
              };
            }),
          },
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
    userRepository = module.get(UserRepository);
    tenantRepository = module.get(TenantRepository);
    jwtService = module.get(JwtService);
    configService = module.get(ConfigService);
  });

  // ── validateUser ───────────────────────────────────────────────────────────

  describe('validateUser', () => {
    it('returns the User for valid email + password credentials', async () => {
      const tenant = makeTenant();
      const user = makeUser();
      tenantRepository.findBySlug.mockResolvedValueOnce(tenant);
      userRepository.findByEmail.mockResolvedValueOnce(user);

      const result = await service.validateUser('admin@acme.com', 'correct-password', 'acme');

      expect(result).toBe(user);
      expect(tenantRepository.findBySlug).toHaveBeenCalledWith('acme');
      expect(userRepository.findByEmail).toHaveBeenCalledWith('admin@acme.com', tenant.id);
    });

    it.each([
      ['missing', 'TWO_FACTOR_REQUIRED', 0],
      ['wrong', 'TWO_FACTOR_INVALID', 1],
    ])(
      'second factor %s: refuses, keeps the failure counter, counts only a wrong code',
      async (factor, code, failures) => {
        tenantRepository.findBySlug.mockResolvedValue(makeTenant());
        userRepository.findByEmail.mockResolvedValue(makeUser());
        twoFactor.check.mockResolvedValue(factor);
        await expect(
          service.validateUser('admin@acme.com', 'correct-password', 'acme', '123456'),
        ).rejects.toMatchObject({ code, status: 401 });
        expect(userRepository.clearLoginAttempts).not.toHaveBeenCalled();
        expect(userRepository.recordLoginFailure).toHaveBeenCalledTimes(failures);
      },
    );

    it('does not ask for the second factor after a wrong password', async () => {
      tenantRepository.findBySlug.mockResolvedValue(makeTenant());
      userRepository.findByEmail.mockResolvedValue(makeUser());
      await expect(service.validateUser('admin@acme.com', 'wrong', 'acme')).rejects.toMatchObject({
        code: 'UNAUTHORIZED',
      });
      expect(twoFactor.check).not.toHaveBeenCalled();
    });

    it('throws 401 when tenant does not exist', async () => {
      tenantRepository.findBySlug.mockResolvedValueOnce(null);

      await expect(service.validateUser('x@x.com', 'pass', 'no-tenant')).rejects.toThrow(
        AppException,
      );
    });

    it('throws 401 when user is not found', async () => {
      tenantRepository.findBySlug.mockResolvedValueOnce(makeTenant());
      userRepository.findByEmail.mockResolvedValueOnce(null);

      await expect(service.validateUser('unknown@acme.com', 'pass', 'acme')).rejects.toThrow(
        AppException,
      );
    });

    it('throws 401 when user has no passwordHash (PIN-only account)', async () => {
      tenantRepository.findBySlug.mockResolvedValueOnce(makeTenant());
      userRepository.findByEmail.mockResolvedValueOnce(makeUser({ passwordHash: null }));

      await expect(service.validateUser('admin@acme.com', 'pass', 'acme')).rejects.toThrow(
        AppException,
      );
    });

    it('throws 401 for wrong password', async () => {
      tenantRepository.findBySlug.mockResolvedValueOnce(makeTenant());
      userRepository.findByEmail.mockResolvedValueOnce(makeUser());

      await expect(
        service.validateUser('admin@acme.com', 'wrong-password', 'acme'),
      ).rejects.toThrow(AppException);
    });
  });

  // ── validatePin ────────────────────────────────────────────────────────────

  describe('validatePin', () => {
    it('returns the User for a valid PIN (WORKER role)', async () => {
      const tenant = makeTenant();
      const worker = makeUser({
        role: Role.WORKER,
        pinHash: bcrypt.hashSync('1234', 10),
        passwordHash: null,
      });
      tenantRepository.findBySlug.mockResolvedValueOnce(tenant);
      userRepository.findByEmail.mockResolvedValueOnce(worker);

      const result = await service.validatePin('worker@acme.com', '1234', 'acme');

      expect(result).toBe(worker);
    });

    it('throws 403 for non-WORKER role', async () => {
      const tenant = makeTenant();
      const manager = makeUser({ role: Role.MANAGER, pinHash: bcrypt.hashSync('1234', 10) });
      tenantRepository.findBySlug.mockResolvedValueOnce(tenant);
      userRepository.findByEmail.mockResolvedValueOnce(manager);

      await expect(service.validatePin('manager@acme.com', '1234', 'acme')).rejects.toThrow(
        AppException,
      );
    });

    it('throws 401 for wrong PIN', async () => {
      const tenant = makeTenant();
      const worker = makeUser({ role: Role.WORKER, pinHash: bcrypt.hashSync('1234', 10) });
      tenantRepository.findBySlug.mockResolvedValueOnce(tenant);
      userRepository.findByEmail.mockResolvedValueOnce(worker);

      await expect(service.validatePin('worker@acme.com', '9999', 'acme')).rejects.toThrow(
        AppException,
      );
    });

    it('throws 401 when PIN is not configured for WORKER account', async () => {
      tenantRepository.findBySlug.mockResolvedValueOnce(makeTenant());
      userRepository.findByEmail.mockResolvedValueOnce(
        makeUser({ role: Role.WORKER, pinHash: null }),
      );

      await expect(service.validatePin('worker@acme.com', '1234', 'acme')).rejects.toThrow(
        /PIN login is not configured/,
      );
    });

    it('throws 401 when tenant or worker does not exist', async () => {
      tenantRepository.findBySlug.mockResolvedValueOnce(null);
      await expect(service.validatePin('worker@acme.com', '1234', 'unknown')).rejects.toThrow(
        /Invalid credentials/,
      );

      tenantRepository.findBySlug.mockResolvedValueOnce(makeTenant());
      userRepository.findByEmail.mockResolvedValueOnce(null);
      await expect(service.validatePin('missing@acme.com', '1234', 'acme')).rejects.toThrow(
        /Invalid credentials/,
      );
    });

    it('locks PIN login after five failed attempts', async () => {
      const tenant = makeTenant();
      const worker = makeUser({
        role: Role.WORKER,
        pinHash: bcrypt.hashSync('1234', 10),
        failedLoginAttempts: 0,
        loginLockedUntil: null,
      });
      tenantRepository.findBySlug.mockResolvedValue(tenant);
      userRepository.findByEmail.mockResolvedValue(worker);
      userRepository.recordLoginFailure.mockImplementation(async (_id, max, lockMs) => {
        worker.failedLoginAttempts += 1;
        if (worker.failedLoginAttempts >= max)
          worker.loginLockedUntil = new Date(Date.now() + lockMs);
      });

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await expect(service.validatePin('worker@acme.com', '9999', 'acme')).rejects.toThrow(
          /Invalid credentials/,
        );
      }

      await expect(service.validatePin('worker@acme.com', '1234', 'acme')).rejects.toThrow(
        /Too many attempts/,
      );
    });
  });

  // ── login ──────────────────────────────────────────────────────────────────

  describe('login', () => {
    it('issues tokens and persists refresh hash', async () => {
      const user = makeUser();
      jwtService.signAsync.mockResolvedValue('signed-token');
      configService.get.mockImplementation((key: string) => {
        if (key === 'jwt.refreshSecret') return 'test-refresh-secret';
        return {
          secret: 's',
          expiresIn: '1h',
          refreshSecret: 'rs',
          refreshExpiresIn: '7d',
          mobilePinExpiresIn: '12h',
        };
      });

      const result = await service.login(user);

      expect(result.accessToken).toBe('signed-token');
      expect(result.refreshToken).toBe('signed-token');
      expect(result.role).toBe(Role.WAREHOUSE_ADMIN);
      expect(result.expiresIn).toBe(3600);
      expect(sessions.create).toHaveBeenCalledWith(
        expect.objectContaining({ userId: user.id, tenantId: user.tenantId }),
      );
      expect(userRepository.updateLastLogin).toHaveBeenCalledWith(user.id);
    });
  });

  it('a PIN session lives 12 hours and keeps that after a refresh', async () => {
    const user = makeUser({ role: Role.WORKER });
    const hours = (at: Date) => Math.round((at.getTime() - Date.now()) / 3_600_000);
    await service.login(user, true);
    const created = sessions.create.mock.calls[0][0];
    expect(hours(created.expiresAt)).toBe(12);
    expect(jwtService.signAsync).toHaveBeenLastCalledWith(
      expect.objectContaining({ typ: 'refresh', pin: true }),
      expect.objectContaining({ expiresIn: '12h' }),
    );

    jwtService.verify.mockReturnValue({
      sub: user.id,
      tenantId: user.tenantId,
      sid: created.id,
      typ: 'refresh',
      jti: 'j',
      pin: true,
    });
    userRepository.findById.mockResolvedValue(user);
    tenantRepository.findActiveById.mockResolvedValue(makeTenant());
    jwtService.signAsync.mockResolvedValue('next-token' as never);
    await service.refresh('mock-token');
    expect(hours(sessions.rows.get(created.id)!.expiresAt)).toBe(12);

    await service.login(user);
    expect(hours(sessions.create.mock.calls[1][0].expiresAt)).toBe(24 * 7);
  });

  it('a PIN session does not outlive a raised role', async () => {
    const user = makeUser({ role: Role.WORKER });
    await service.login(user, true);
    const { id } = sessions.create.mock.calls[0][0];
    jwtService.verify.mockReturnValue({
      sub: user.id,
      tenantId: user.tenantId,
      sid: id,
      typ: 'refresh',
      jti: 'j',
      pin: true,
    });
    userRepository.findById.mockResolvedValue(makeUser({ id: user.id, role: Role.MANAGER }));
    tenantRepository.findActiveById.mockResolvedValue(makeTenant());
    await expect(service.refresh('mock-token')).rejects.toThrow('Session is no longer valid');
    expect(sessions.rows.get(id)!.revokedAt).toBeTruthy();
  });

  // ── hashPassword / hashPin ─────────────────────────────────────────────────

  describe('hashPassword', () => {
    it('returns a bcrypt hash that verifies against the plain text', async () => {
      const hash = await service.hashPassword('my-secret');
      const valid = await bcrypt.compare('my-secret', hash);
      expect(valid).toBe(true);
    });
  });

  describe('hashPin', () => {
    it('returns a bcrypt hash that verifies against the plain PIN', async () => {
      const hash = await service.hashPin('5678');
      const valid = await bcrypt.compare('5678', hash);
      expect(valid).toBe(true);
    });
  });

  describe('refresh sessions', () => {
    const oldToken = `header.${'p'.repeat(180)}.same-iat-signature-a`;

    function seedSession() {
      const user = makeUser();
      sessions.rows.set('session-1', {
        id: 'session-1',
        userId: user.id,
        tenantId: user.tenantId,
        refreshHash: digestRefreshToken(oldToken),
        previousRefreshHash: null,
        expiresAt: new Date(Date.now() + 60_000),
        rotatedAt: null,
        revokedAt: null,
      });
      userRepository.findById.mockResolvedValue(user);
      tenantRepository.findActiveById.mockResolvedValue(makeTenant());
      jwtService.verify.mockReturnValue({
        sub: user.id,
        email: user.email,
        tenantId: user.tenantId,
        role: user.role,
        sid: 'session-1',
        typ: 'refresh',
        jti: 'jti-old',
        iat: 1_700_000_000,
      });
      let issued = 0;
      jwtService.signAsync.mockImplementation(async (payload: { typ?: string; jti?: string }) => {
        if (payload.typ === 'refresh') {
          issued += 1;
          return `header.${'p'.repeat(180)}.same-iat-signature-${issued}`;
        }
        return 'access-token';
      });
      return user;
    }

    it('rotates once when two refreshes race', async () => {
      seedSession();
      const [first, second] = await Promise.allSettled([
        service.refresh(oldToken),
        service.refresh(oldToken),
      ]);
      const ok = [first, second].filter((item) => item.status === 'fulfilled');
      const denied = [first, second].filter((item) => item.status === 'rejected');
      expect(ok).toHaveLength(1);
      expect(denied).toHaveLength(1);
      expect(denied[0]).toMatchObject({ reason: { code: 'REFRESH_ROTATED' } });
      expect(sessions.rows.get('session-1')?.revokedAt).toBeNull();
    });

    it('rejects an old refresh token after the race window, including a long same-iat token', async () => {
      seedSession();
      const rotated = await service.refresh(oldToken);
      const row = sessions.rows.get('session-1');
      if (!row) throw new Error('missing session');
      row.rotatedAt = new Date(Date.now() - 10_000);
      await expect(service.refresh(oldToken)).rejects.toThrow(/reuse/);
      expect(sessions.rows.get('session-1')?.revokedAt).not.toBeNull();
      await expect(service.refresh(rotated.refreshToken)).rejects.toThrow(AppException);
    });

    it('closes refresh after logout and after deactivation', async () => {
      const user = seedSession();
      await service.logout('session-1', user.id);
      await expect(service.refresh(oldToken)).rejects.toThrow(/no longer valid/);

      seedSession();
      user.isActive = false;
      userRepository.findById.mockResolvedValue(user);
      await expect(service.refresh(oldToken)).rejects.toThrow(/no longer valid/);
      expect(sessions.rows.get('session-1')?.revokedAt).not.toBeNull();
    });
  });

  it('digest differs for long tokens that bcrypt treats as the same', async () => {
    const shared = 'h'.repeat(80);
    const first = `${shared}.same-iat-a`;
    const second = `${shared}.same-iat-b`;
    expect(digestRefreshToken(first)).not.toBe(digestRefreshToken(second));
    const bcryptHash = await bcrypt.hash(first, 4);
    expect(await bcrypt.compare(second, bcryptHash)).toBe(true);
  });

  describe('login attempts', () => {
    it('locks password and PIN attempts after five failures', async () => {
      const tenant = makeTenant();
      const user = makeUser({ failedLoginAttempts: 0, loginLockedUntil: null });
      tenantRepository.findBySlug.mockResolvedValue(tenant);
      userRepository.findByEmail.mockResolvedValue(user);
      userRepository.recordLoginFailure.mockImplementation(async (_id, max, lockMs) => {
        user.failedLoginAttempts += 1;
        if (user.failedLoginAttempts >= max) user.loginLockedUntil = new Date(Date.now() + lockMs);
      });

      for (let attempt = 0; attempt < 5; attempt += 1) {
        await expect(
          service.validateUser('admin@acme.com', 'wrong-password', 'acme'),
        ).rejects.toThrow(/Invalid credentials/);
      }
      await expect(
        service.validateUser('admin@acme.com', 'correct-password', 'acme'),
      ).rejects.toThrow(/Too many attempts/);
    });
  });
});
