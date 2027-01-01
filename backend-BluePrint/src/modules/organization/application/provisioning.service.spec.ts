import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  newInvitationToken,
  provisioningFingerprint,
  validateOrganizationDraft,
} from '../domain/provisioning';
import { ProvisioningService } from './provisioning.service';

const NOW = new Date('2027-01-31T12:00:00Z');
const ACTOR = '11111111-1111-4111-8111-111111111111';
const TENANT = '22222222-2222-4222-8222-222222222222';

/** Fake DataSource: the handler answers each SQL statement; every statement is recorded. */
function fakeDb(handler: (sql: string, params: unknown[]) => unknown[]) {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const manager = {
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      calls.push({ sql, params });
      return handler(sql, params);
    }),
  };
  const dataSource = { transaction: jest.fn(async (fn: (m: unknown) => unknown) => fn(manager)) };
  return { dataSource, calls };
}

const storage = { ensureForTenant: jest.fn().mockResolvedValue({}) };
const build = (handler: (sql: string, params: unknown[]) => unknown[]) => {
  const db = fakeDb(handler);
  const service = new ProvisioningService(db.dataSource as never, () => NOW, storage as never);
  return { service, ...db };
};
const created = (sql: string) => sql.includes('INSERT INTO tenants');
const tenantRow = (over: Record<string, unknown> = {}) => [
  {
    id: TENANT,
    is_active: true,
    activated_at: null,
    trial_ends_at: null,
    operational_profile: 'MICRO',
    ...over,
  },
];

const draft = {
  name: 'Synthetic Shop',
  slug: 'synthetic-shop',
  operationalProfile: 'MICRO',
  industryProfile: 'RETAIL',
  provisioningKey: 'prov-0001-abc',
};

beforeEach(() => storage.ensureForTenant.mockClear());

describe('ProvisioningService.createOrganization', () => {
  it('creates the organisation and records an audit row in the same transaction', async () => {
    const { service, calls } = build((sql) => {
      if (sql.includes('SELECT id, name')) return [];
      if (created(sql)) return [{ id: TENANT }];
      return [];
    });
    const result = await service.createOrganization(ACTOR, draft);
    expect(result).toEqual({ tenantId: expect.any(String), created: true });
    expect(
      calls.some(
        (c) => c.sql.includes('platform_audit_log') && c.params[2] === 'ORGANIZATION_CREATED',
      ),
    ).toBe(true);
  });

  const fingerprintOf = (d: typeof draft) => provisioningFingerprint(validateOrganizationDraft(d));

  it('is idempotent: the same key and details return the existing organisation, with no second audit row', async () => {
    // INSERT ... ON CONFLICT DO NOTHING returns no row; the re-read by provisioning key finds the winner.
    const { service, calls } = build((sql) =>
      created(sql)
        ? []
        : sql.includes('provisioning_fingerprint FROM tenants WHERE provisioning_key')
          ? [{ id: TENANT, provisioning_fingerprint: fingerprintOf(draft) }]
          : [],
    );
    expect(await service.createOrganization(ACTOR, draft)).toEqual({
      tenantId: TENANT,
      created: false,
    });
    expect(calls.some((c) => c.sql.includes('platform_audit_log'))).toBe(false);
  });

  it('refuses a reused key with different details', async () => {
    const { service } = build((sql) =>
      created(sql)
        ? []
        : sql.includes('provisioning_fingerprint FROM tenants WHERE provisioning_key')
          ? [
              {
                id: TENANT,
                provisioning_fingerprint: fingerprintOf({ ...draft, operationalProfile: 'WMS' }),
              },
            ]
          : [],
    );
    await expect(service.createOrganization(ACTOR, draft)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('refuses an invalid draft before touching the database', async () => {
    const { service, dataSource } = build(() => []);
    await expect(
      service.createOrganization(ACTOR, { ...draft, operationalProfile: 'ENTERPRISE' }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });
});

describe('ProvisioningService.activateOrganization', () => {
  it('starts the three-month trial once and provisions MICRO storage', async () => {
    const { service, calls } = build((sql) => (sql.includes('FOR UPDATE') ? tenantRow() : []));
    const result = await service.activateOrganization(ACTOR, TENANT, 'UTC');
    expect(result.activated).toBe(true);
    expect(result.trialEndsAt?.toISOString()).toBe('2027-04-30T12:00:00.000Z');
    // Storage joins the activation transaction through the same EntityManager.
    expect(storage.ensureForTenant).toHaveBeenCalledWith(TENANT, expect.anything());
    expect(
      calls.some((c) => c.sql.includes('UPDATE tenants') && c.sql.includes('activated_at')),
    ).toBe(true);
  });

  it('does not restart the trial on a repeated activation', async () => {
    const { service, calls } = build((sql) =>
      sql.includes('FOR UPDATE')
        ? tenantRow({
            activated_at: new Date('2027-01-01T00:00:00Z'),
            trial_ends_at: new Date('2027-04-01T00:00:00Z'),
          })
        : [],
    );
    const result = await service.activateOrganization(ACTOR, TENANT);
    expect(result.activated).toBe(false);
    expect(calls.some((c) => c.sql.includes('UPDATE tenants'))).toBe(false);
  });

  it('reports an unknown organisation as not found', async () => {
    const { service } = build(() => []);
    await expect(service.activateOrganization(ACTOR, TENANT)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('ProvisioningService.inviteAdministrator', () => {
  const input = { email: 'Owner@Example.Invalid', firstName: 'Synthetic', lastName: 'Owner' };

  it('refuses an invitation before the organisation is activated', async () => {
    const { service } = build((sql) =>
      sql.includes('FOR UPDATE') ? tenantRow({ activated_at: null }) : [],
    );
    await expect(service.inviteAdministrator(ACTOR, TENANT, input)).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('returns the raw token once and stores only its hash', async () => {
    const { service, calls } = build((sql) =>
      sql.includes('FOR UPDATE') ? tenantRow({ activated_at: NOW }) : [],
    );
    const { token, expiresAt } = await service.inviteAdministrator(ACTOR, TENANT, input);
    expect(token.length).toBeGreaterThanOrEqual(40);
    expect(expiresAt.getTime() - NOW.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
    const insert = calls.find((c) => c.sql.includes('INSERT INTO organization_invitations'))!;
    expect(insert.params).not.toContain(token);
    expect(insert.params).toContain('owner@example.invalid');
  });
});

describe('ProvisioningService.acceptInvitation', () => {
  const password = 'correct horse battery';
  const invitation = (over: Record<string, unknown> = {}) => [
    {
      id: '33333333-3333-4333-8333-333333333333',
      tenant_id: TENANT,
      email: 'owner@example.invalid',
      first_name: 'Synthetic',
      last_name: 'Owner',
      role: 'SUPER_ADMIN',
      expires_at: new Date('2027-02-07T00:00:00Z'),
      consumed_at: null,
      revoked_at: null,
      ...over,
    },
  ];

  it('creates the account with the invitation role and consumes the token', async () => {
    const { service, calls } = build((sql) => {
      if (sql.includes('FROM organization_invitations')) return invitation();
      if (sql.includes('FOR UPDATE')) return tenantRow({ activated_at: NOW });
      return [];
    });
    const { tenantId } = await service.acceptInvitation('x'.repeat(43), password);
    expect(tenantId).toBe(TENANT);
    const userInsert = calls.find((c) => c.sql.startsWith('INSERT INTO users'))!;
    expect(userInsert.params).toContain('SUPER_ADMIN');
    expect(calls.some((c) => c.sql.includes('SET consumed_at'))).toBe(true);
  });

  it('refuses a reused token with the same generic answer as an unknown one', async () => {
    const { service } = build((sql) =>
      sql.includes('FROM organization_invitations') ? invitation({ consumed_at: NOW }) : [],
    );
    await expect(service.acceptInvitation('x'.repeat(43), password)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('refuses an expired token', async () => {
    const { service } = build((sql) =>
      sql.includes('FROM organization_invitations')
        ? invitation({ expires_at: new Date('2027-01-01T00:00:00Z') })
        : [],
    );
    await expect(service.acceptInvitation('x'.repeat(43), password)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('refuses a revoked token', async () => {
    const { service } = build((sql) =>
      sql.includes('FROM organization_invitations') ? invitation({ revoked_at: NOW }) : [],
    );
    await expect(service.acceptInvitation('x'.repeat(43), password)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('refuses a short password before any database work', async () => {
    const { service, dataSource } = build(() => []);
    await expect(
      service.acceptInvitation(newInvitationToken().token, 'short'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });
});
