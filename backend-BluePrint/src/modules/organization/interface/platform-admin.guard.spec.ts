import { ForbiddenException } from '@nestjs/common';
import { PlatformAdminGuard } from './platform-admin.guard';

const ctx = (user?: { sub: string; role?: string }) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ user }) }) }) as never;

describe('PlatformAdminGuard', () => {
  it('refuses a tenant SUPER_ADMIN who holds no platform grant', async () => {
    const guard = new PlatformAdminGuard({ query: jest.fn().mockResolvedValue([]) } as never);
    await expect(guard.canActivate(ctx({ sub: 'u1', role: 'SUPER_ADMIN' }))).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('allows a user with an active platform grant', async () => {
    const guard = new PlatformAdminGuard({ query: jest.fn().mockResolvedValue([{ '?column?': 1 }]) } as never);
    await expect(guard.canActivate(ctx({ sub: 'p1' }))).resolves.toBe(true);
  });

  it('refuses a request with no authenticated user', async () => {
    const guard = new PlatformAdminGuard({ query: jest.fn() } as never);
    await expect(guard.canActivate(ctx(undefined))).rejects.toBeInstanceOf(ForbiddenException);
  });
});
