import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtPayload } from '../../../../../shared/decorators/current-user.decorator';
import { Role } from '../../../../../shared/types/role.enum';
import { SessionRepository } from '../../../infrastructure/repositories/session.repository';
import { JwtStrategy } from '../jwt.strategy';

/** Which sessions count as open is decided in SQL: see session-access.migrated.pg.spec.ts. */
describe('JwtStrategy', () => {
  const payload: JwtPayload = {
    sub: 'user-1',
    email: 'worker@acme.com',
    tenantId: 'tenant-1',
    role: Role.WORKER,
    sid: 'session-1',
    typ: 'access',
  };
  const row = {
    email: 'new@acme.com',
    role: Role.MANAGER,
    can_write: false,
    read_warehouse_ids: [] as string[] | null,
    subscription_status: 'ACTIVE',
    trial_ends_at: null,
    is_active: true,
    activated_at: null,
  };
  const findOpenAccess = jest.fn();
  const strategy = new JwtStrategy(
    { getOrThrow: () => 'test-jwt-secret' } as unknown as ConfigService,
    { findOpenAccess } as unknown as SessionRepository,
  );
  beforeEach(() => findOpenAccess.mockReset().mockResolvedValue(row));

  it('returns the current database role, write flag and warehouse list, not the token values', async () => {
    await expect(strategy.validate({}, payload)).resolves.toMatchObject({
      role: Role.MANAGER,
      email: 'new@acme.com',
      can_write: false,
      read_warehouses: [], // an empty list denies every warehouse and must not turn into null
    });
    findOpenAccess.mockResolvedValue({ ...row, read_warehouse_ids: null });
    await expect(strategy.validate({}, payload)).resolves.toMatchObject({ read_warehouses: null });
  });

  it('asks the database once per request and again for the next request', async () => {
    const request = {};
    await strategy.validate(request, payload);
    await strategy.validate(request, payload);
    expect(findOpenAccess).toHaveBeenCalledTimes(1);
    findOpenAccess.mockResolvedValue(null);
    await expect(strategy.validate({}, payload)).rejects.toThrow(UnauthorizedException);
  });

  it('a PIN session ends when the worker gets a higher role', async () => {
    await expect(strategy.validate({}, { ...payload, pin: true })).rejects.toThrow(
      UnauthorizedException,
    );
    findOpenAccess.mockResolvedValue({ ...row, role: Role.WORKER });
    await expect(strategy.validate({}, { ...payload, pin: true })).resolves.toBeDefined();
  });

  it('rejects a token without a session id', async () => {
    await expect(strategy.validate({}, { ...payload, sid: undefined })).rejects.toThrow(
      UnauthorizedException,
    );
    expect(findOpenAccess).not.toHaveBeenCalled();
  });
});
