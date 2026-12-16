import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { JwtPayload } from '../../../../../shared/decorators/current-user.decorator';
import { Role } from '../../../../../shared/types/role.enum';
import { Tenant } from '../../../domain/entities/tenant.entity';
import { UserSession } from '../../../domain/entities/user-session.entity';
import { User } from '../../../domain/entities/user.entity';
import { SessionRepository } from '../../../infrastructure/repositories/session.repository';
import { TenantRepository } from '../../../infrastructure/repositories/tenant.repository';
import { UserRepository } from '../../../infrastructure/repositories/user.repository';
import { JwtStrategy } from '../jwt.strategy';

describe('JwtStrategy', () => {
  let strategy: JwtStrategy;
  let users: jest.Mocked<Pick<UserRepository, 'findById'>>;
  let tenants: jest.Mocked<Pick<TenantRepository, 'findActiveById'>>;
  let sessions: jest.Mocked<Pick<SessionRepository, 'findById'>>;

  const basePayload: JwtPayload = {
    sub: 'user-1',
    email: 'worker@acme.com',
    tenantId: 'tenant-1',
    role: Role.WORKER,
    sid: 'session-1',
    typ: 'access',
  };

  const makeUser = (overrides: Partial<User> = {}): User =>
    Object.assign(new User(), {
      id: 'user-1',
      tenantId: 'tenant-1',
      email: 'worker@acme.com',
      role: Role.WORKER,
      isActive: true,
      ...overrides,
    });

  const makeTenant = (overrides: Partial<Tenant> = {}): Tenant =>
    Object.assign(new Tenant(), {
      id: 'tenant-1',
      slug: 'acme',
      name: 'Acme',
      isActive: true,
      ...overrides,
    });

  const makeSession = (overrides: Partial<UserSession> = {}): UserSession =>
    Object.assign(new UserSession(), {
      id: 'session-1',
      tenantId: 'tenant-1',
      userId: 'user-1',
      refreshHash: 'hash',
      previousRefreshHash: null,
      expiresAt: new Date(Date.now() + 60_000),
      rotatedAt: null,
      revokedAt: null,
      ...overrides,
    });

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        JwtStrategy,
        {
          provide: ConfigService,
          useValue: { get: jest.fn().mockReturnValue('test-jwt-secret') },
        },
        {
          provide: UserRepository,
          useValue: { findById: jest.fn() },
        },
        {
          provide: TenantRepository,
          useValue: { findActiveById: jest.fn() },
        },
        {
          provide: SessionRepository,
          useValue: { findById: jest.fn() },
        },
      ],
    }).compile();

    strategy = module.get(JwtStrategy);
    users = module.get(UserRepository);
    tenants = module.get(TenantRepository);
    sessions = module.get(SessionRepository);
  });

  it('accepts an active open session and returns the current DB role', async () => {
    users.findById.mockResolvedValueOnce(makeUser({ role: Role.MANAGER }));
    tenants.findActiveById.mockResolvedValueOnce(makeTenant());
    sessions.findById.mockResolvedValueOnce(makeSession());

    const result = await strategy.validate(basePayload);

    expect(result.role).toBe(Role.MANAGER);
    expect(result.email).toBe('worker@acme.com');
  });

  it('rejects a revoked session immediately', async () => {
    users.findById.mockResolvedValueOnce(makeUser());
    tenants.findActiveById.mockResolvedValueOnce(makeTenant());
    sessions.findById.mockResolvedValueOnce(makeSession({ revokedAt: new Date() }));

    await expect(strategy.validate(basePayload)).rejects.toThrow(UnauthorizedException);
  });

  it('rejects an expired session', async () => {
    users.findById.mockResolvedValueOnce(makeUser());
    tenants.findActiveById.mockResolvedValueOnce(makeTenant());
    sessions.findById.mockResolvedValueOnce(makeSession({ expiresAt: new Date(Date.now() - 1_000) }));

    await expect(strategy.validate(basePayload)).rejects.toThrow(UnauthorizedException);
  });

  it('rejects an inactive user, inactive tenant, or mismatched session userId', async () => {
    users.findById.mockResolvedValueOnce(makeUser({ isActive: false }));
    tenants.findActiveById.mockResolvedValueOnce(makeTenant());
    sessions.findById.mockResolvedValueOnce(makeSession());
    await expect(strategy.validate(basePayload)).rejects.toThrow(UnauthorizedException);

    users.findById.mockResolvedValueOnce(makeUser());
    tenants.findActiveById.mockResolvedValueOnce(null);
    sessions.findById.mockResolvedValueOnce(makeSession());
    await expect(strategy.validate(basePayload)).rejects.toThrow(UnauthorizedException);

    users.findById.mockResolvedValueOnce(makeUser());
    tenants.findActiveById.mockResolvedValueOnce(makeTenant());
    sessions.findById.mockResolvedValueOnce(makeSession({ userId: 'other-user' }));
    await expect(strategy.validate(basePayload)).rejects.toThrow(UnauthorizedException);
  });
});
