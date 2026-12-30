import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PlatformAdminGuard, PLATFORM_PERMISSION_KEY } from './platform-admin.guard';
import { PlatformPermission } from '../domain/platform-permissions';

const ctx = (user?: { sub: string; pin?: boolean }) =>
  ({
    switchToHttp: () => ({ getRequest: () => ({ user }) }),
    getHandler: () => () => undefined,
  }) as never;

/** A guard whose database answers with the given grant rows, and whose route requires `required`. */
function guardWith(rows: unknown[], required?: PlatformPermission) {
  const reflector = { get: jest.fn().mockReturnValue(required) } as unknown as Reflector;
  return new PlatformAdminGuard({ query: jest.fn().mockResolvedValue(rows) } as never, reflector);
}

describe('PlatformAdminGuard', () => {
  it('refuses a tenant SUPER_ADMIN who holds no platform grant', async () => {
    await expect(guardWith([]).canActivate(ctx({ sub: 'u1' }))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('refuses a request with no authenticated user', async () => {
    await expect(guardWith([]).canActivate(ctx(undefined))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('refuses a session opened with a PIN, whatever the grant', async () => {
    const guard = guardWith([{ role: 'PLATFORM_SUPER_ADMIN' }]);
    await expect(guard.canActivate(ctx({ sub: 'p1', pin: true }))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('lets a super administrator through every permission', async () => {
    const guard = guardWith(
      [{ role: 'PLATFORM_SUPER_ADMIN' }],
      PlatformPermission.PLATFORM_ADMINS_MANAGE,
    );
    await expect(guard.canActivate(ctx({ sub: 'p1' }))).resolves.toBe(true);
  });

  it('refuses a platform administrator the permission to manage platform administrators', async () => {
    const guard = guardWith(
      [{ role: 'PLATFORM_ADMIN' }],
      PlatformPermission.PLATFORM_ADMINS_MANAGE,
    );
    await expect(guard.canActivate(ctx({ sub: 'p2' }))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('lets a platform administrator use an explicitly granted permission', async () => {
    const guard = guardWith([{ role: 'PLATFORM_ADMIN' }], PlatformPermission.ORGANIZATIONS_SUSPEND);
    await expect(guard.canActivate(ctx({ sub: 'p2' }))).resolves.toBe(true);
  });

  it('allows any active grant on a route that names no permission', async () => {
    await expect(
      guardWith([{ role: 'PLATFORM_ADMIN' }]).canActivate(ctx({ sub: 'p2' })),
    ).resolves.toBe(true);
  });

  it('reads the key the decorator writes', () => {
    expect(PLATFORM_PERMISSION_KEY).toBe('platformPermission');
  });
});
