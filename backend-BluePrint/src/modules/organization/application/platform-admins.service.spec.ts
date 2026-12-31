import { ConflictException, NotFoundException } from '@nestjs/common';
import { PlatformAdminsService } from './platform-admins.service';

const ACTOR = '11111111-1111-4111-8111-111111111111';
const A = '22222222-2222-4222-8222-222222222222';
const B = '33333333-3333-4333-8333-333333333333';

/** Fake DataSource: the handler answers by statement; every statement is recorded. */
function build(handler: (sql: string, params: unknown[]) => unknown[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const manager = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return handler(sql, params);
    }),
  };
  const dataSource = { transaction: jest.fn(async (fn: (m: unknown) => unknown) => fn(manager)) };
  return { service: new PlatformAdminsService(dataSource as never), calls };
}

describe('PlatformAdminsService.revoke', () => {
  it('refuses to remove the last active super administrator', async () => {
    const { service, calls } = build((sql) => {
      if (sql.includes("role = 'PLATFORM_SUPER_ADMIN' AND revoked_at IS NULL FOR UPDATE"))
        return [{ user_id: A }];
      if (sql.includes('WHERE user_id = $1 AND revoked_at IS NULL FOR UPDATE'))
        return [{ role: 'PLATFORM_SUPER_ADMIN' }];
      return [];
    });
    await expect(service.revoke(ACTOR, A, 'Synthetic test')).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(calls.some((c) => c.sql.startsWith('UPDATE platform_admins'))).toBe(false);
  });

  it('removes a super administrator while another one remains, and audits it', async () => {
    const { service, calls } = build((sql) => {
      if (sql.includes("role = 'PLATFORM_SUPER_ADMIN' AND revoked_at IS NULL FOR UPDATE"))
        return [{ user_id: A }, { user_id: B }];
      if (sql.includes('WHERE user_id = $1 AND revoked_at IS NULL FOR UPDATE'))
        return [{ role: 'PLATFORM_SUPER_ADMIN' }];
      return [];
    });
    await service.revoke(ACTOR, A, 'Synthetic test');
    expect(calls.some((c) => c.sql.startsWith('UPDATE platform_admins SET revoked_at'))).toBe(true);
    expect(
      calls.some(
        (c) => c.sql.includes('platform_audit_log') && c.params[2] === 'PLATFORM_ROLE_REVOKED',
      ),
    ).toBe(true);
  });

  it('allows removing a platform administrator who is not a super administrator', async () => {
    const { service } = build((sql) => {
      if (sql.includes("role = 'PLATFORM_SUPER_ADMIN' AND revoked_at IS NULL FOR UPDATE"))
        return [{ user_id: B }];
      if (sql.includes('WHERE user_id = $1 AND revoked_at IS NULL FOR UPDATE'))
        return [{ role: 'PLATFORM_ADMIN' }];
      return [];
    });
    await expect(service.revoke(ACTOR, A, 'Synthetic test')).resolves.toBeUndefined();
  });

  it('reports a user without an active platform role as not found', async () => {
    const { service } = build(() => []);
    await expect(service.revoke(ACTOR, A, 'Synthetic test')).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('requires a reason', async () => {
    const { service } = build(() => []);
    await expect(service.revoke(ACTOR, A, '   ')).rejects.toThrow('reason is required');
  });
});

describe('PlatformAdminsService.grant', () => {
  it('refuses a user who already holds an active platform role', async () => {
    const { service } = build((sql) => {
      if (sql.includes('FROM users WHERE id')) return [{ id: A, is_active: true }];
      if (sql.includes('FROM platform_admins WHERE user_id'))
        return [{ role: 'PLATFORM_ADMIN', revoked_at: null }];
      return [];
    });
    await expect(
      service.grant(ACTOR, A, 'PLATFORM_ADMIN', 'Synthetic test'),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('refuses an inactive user', async () => {
    const { service } = build((sql) =>
      sql.includes('FROM users WHERE id') ? [{ id: A, is_active: false }] : [],
    );
    await expect(
      service.grant(ACTOR, A, 'PLATFORM_ADMIN', 'Synthetic test'),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('refuses an unknown role', async () => {
    const { service } = build(() => []);
    await expect(service.grant(ACTOR, A, 'TENANT_ROOT' as never, 'Synthetic test')).rejects.toThrow(
      'unknown platform role',
    );
  });
});
