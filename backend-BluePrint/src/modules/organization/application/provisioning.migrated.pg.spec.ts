import { BadRequestException, ConflictException, UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { TypeOrmDefaultStorageStore } from '../infrastructure/typeorm-default-storage.store';
import { DefaultStorageService, DefaultStorageStore } from './default-storage.service';
import { ProvisioningService } from './provisioning.service';

/**
 * Platform provisioning against the MIGRATED schema (migrations 001 to 029 applied).
 * Gate: RUN_PROVISIONING_PG=1 and PROVISIONING_PG_* settings. The database name must end in _test.
 * Every tenant created here has the slug prefix `synthetic-prov-` and is removed in afterAll.
 */
const describePg = process.env.RUN_PROVISIONING_PG === '1' ? describe : describe.skip;
const PREFIX = 'synthetic-prov-';
const ACTOR = '00000000-0000-4000-8000-00000000a001';

describePg('Platform provisioning (PostgreSQL, migrated schema)', () => {
  let ds: DataSource;
  let service: ProvisioningService;
  let realStore: DefaultStorageStore;
  const tenantIds: string[] = [];
  const userIds: string[] = [];

  const key = () => `prov-${randomUUID().slice(0, 12)}`;
  const draft = (over: Record<string, unknown> = {}) => ({
    name: 'Synthetic Provisioning Shop',
    slug: `${PREFIX}${randomUUID().slice(0, 8)}`,
    operationalProfile: 'MICRO',
    industryProfile: 'RETAIL',
    provisioningKey: key(),
    ...over,
  });

  beforeAll(async () => {
    const need = [
      'PROVISIONING_PG_HOST',
      'PROVISIONING_PG_PORT',
      'PROVISIONING_PG_DATABASE',
      'PROVISIONING_PG_USER',
      'PROVISIONING_PG_PASSWORD',
    ];
    const missing = need.filter((n) => !process.env[n]);
    if (missing.length) throw new Error(`Set ${missing.join(', ')}`);
    if (!process.env.PROVISIONING_PG_DATABASE!.endsWith('_test'))
      throw new Error('Database name must end with _test');
    ds = new DataSource({
      type: 'postgres',
      host: process.env.PROVISIONING_PG_HOST,
      port: Number(process.env.PROVISIONING_PG_PORT),
      database: process.env.PROVISIONING_PG_DATABASE,
      username: process.env.PROVISIONING_PG_USER,
      password: process.env.PROVISIONING_PG_PASSWORD,
    });
    await ds.initialize();
    realStore = new TypeOrmDefaultStorageStore(ds);
    service = new ProvisioningService(ds, () => new Date(), new DefaultStorageService(realStore));
    // A platform actor must exist for audit foreign keys on invitations; audit itself is not keyed.
    await ds.query(
      `INSERT INTO tenants (id, name, slug) VALUES ('00000000-0000-4000-8000-0000000000aa', 'Synthetic Platform Operator', $1)
       ON CONFLICT DO NOTHING`,
      [`${PREFIX}operator`],
    );
    await ds.query(
      `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active)
       VALUES ($1, '00000000-0000-4000-8000-0000000000aa', 'operator@example.invalid', 'x', 'Synthetic', 'Operator', 'SUPER_ADMIN', true)
       ON CONFLICT DO NOTHING`,
      [ACTOR],
    );
    tenantIds.push('00000000-0000-4000-8000-0000000000aa');
  });

  afterAll(async () => {
    if (!ds?.isInitialized) return;
    await ds.query(`DELETE FROM organization_invitations WHERE created_by = $1`, [ACTOR]);
    for (const t of tenantIds) {
      await ds.query(`DELETE FROM platform_audit_log WHERE target_tenant_id = $1`, [t]);
      await ds.query(`DELETE FROM organization_invitations WHERE tenant_id = $1`, [t]);
      await ds.query(`DELETE FROM cells WHERE tenant_id = $1`, [t]);
      await ds.query(`DELETE FROM zones WHERE tenant_id = $1`, [t]);
      await ds.query(`DELETE FROM warehouses WHERE tenant_id = $1`, [t]);
      await ds.query(`DELETE FROM users WHERE tenant_id = $1 AND id <> $2`, [t, ACTOR]);
      await ds.query(`DELETE FROM tenants WHERE id = $1 AND slug LIKE '${PREFIX}%'`, [t]);
    }
    await ds.destroy();
  });

  const warehouses = async (tenantId: string) =>
    (await ds.query(`SELECT count(*)::int n FROM warehouses WHERE tenant_id = $1`, [tenantId]))[0]
      .n as number;
  const activated = async (tenantId: string) =>
    (
      await ds.query(
        `SELECT activated_at, trial_started_at, trial_ends_at, subscription_status FROM tenants WHERE id = $1`,
        [tenantId],
      )
    )[0];
  const audits = async (tenantId: string, operation: string) =>
    (
      await ds.query(
        `SELECT count(*)::int n FROM platform_audit_log WHERE target_tenant_id = $1 AND operation = $2`,
        [tenantId, operation],
      )
    )[0].n as number;

  describe('creation', () => {
    it('creates a PENDING organisation with no trial and records one audit row', async () => {
      const d = draft();
      const { tenantId, created } = await service.createOrganization(ACTOR, d);
      tenantIds.push(tenantId);
      expect(created).toBe(true);
      const row = (
        await ds.query(
          `SELECT subscription_status, activated_at, trial_ends_at FROM tenants WHERE id = $1`,
          [tenantId],
        )
      )[0];
      expect(row).toMatchObject({
        subscription_status: 'PENDING',
        activated_at: null,
        trial_ends_at: null,
      });
      expect(await audits(tenantId, 'ORGANIZATION_CREATED')).toBe(1);
    });

    it('is idempotent for an identical request, including reordered capabilities', async () => {
      const k = key();
      const first = draft({ provisioningKey: k, capabilities: ['INVENTORY_VIEW', 'RECEIVING'] });
      const a = await service.createOrganization(ACTOR, first);
      tenantIds.push(a.tenantId);
      const b = await service.createOrganization(ACTOR, {
        ...first,
        capabilities: ['RECEIVING', 'INVENTORY_VIEW', 'RECEIVING'],
      });
      expect(b).toEqual({ tenantId: a.tenantId, created: false });
      expect(await audits(a.tenantId, 'ORGANIZATION_CREATED')).toBe(1);
    });

    it('refuses a reused key with different capabilities', async () => {
      const k = key();
      const a = await service.createOrganization(
        ACTOR,
        draft({ provisioningKey: k, capabilities: ['INVENTORY_VIEW'] }),
      );
      tenantIds.push(a.tenantId);
      await expect(
        service.createOrganization(
          ACTOR,
          draft({ provisioningKey: k, capabilities: ['INVENTORY_VIEW', 'RECEIVING'] }),
        ),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses a reused key with a different operational profile', async () => {
      const k = key();
      const a = await service.createOrganization(ACTOR, draft({ provisioningKey: k }));
      tenantIds.push(a.tenantId);
      await expect(
        service.createOrganization(ACTOR, draft({ provisioningKey: k, operationalProfile: 'WMS' })),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('creates exactly one organisation when identical requests race', async () => {
      const k = key();
      const d = draft({ provisioningKey: k });
      const results = await Promise.allSettled(
        [1, 2, 3, 4].map(() => service.createOrganization(ACTOR, d)),
      );
      const ok = results.filter(
        (r): r is PromiseFulfilledResult<{ tenantId: string; created: boolean }> =>
          r.status === 'fulfilled',
      );
      expect(ok.length).toBe(4);
      expect(new Set(ok.map((r) => r.value.tenantId)).size).toBe(1);
      expect(ok.filter((r) => r.value.created).length).toBe(1);
      tenantIds.push(ok[0].value.tenantId);
    });

    it('refuses a duplicate slug with a consistent application error, not a raw database error', async () => {
      const slug = `${PREFIX}dup-${randomUUID().slice(0, 6)}`;
      const a = await service.createOrganization(ACTOR, draft({ slug }));
      tenantIds.push(a.tenantId);
      const err = await service.createOrganization(ACTOR, draft({ slug })).catch((e) => e);
      expect(err).toBeInstanceOf(ConflictException);
      expect(err.message).not.toMatch(/duplicate key|constraint|relation|SQL/i);
    });

    it('lists organisations with a literal search and reports the total past the last page', async () => {
      const token = `Listing${randomUUID().slice(0, 8)}`;
      const { tenantId } = await service.createOrganization(
        ACTOR,
        draft({ name: `Synthetic ${token}` }),
      );
      tenantIds.push(tenantId);
      const found = await service.listOrganizations({ page: 1, pageSize: 10, search: token });
      expect(found.total).toBe(1);
      expect(found.items[0]).toMatchObject({
        id: tenantId,
        subscriptionStatus: 'PENDING',
        isActive: true,
        userCount: 0,
      });
      // A LIKE metacharacter must match literally, not as a wildcard.
      expect((await service.listOrganizations({ page: 1, pageSize: 10, search: '%' })).total).toBe(
        0,
      );
      const beyond = await service.listOrganizations({ page: 999, pageSize: 10, search: token });
      expect(beyond).toMatchObject({ items: [], total: 1 });
    });

    it('refuses an unknown capability before any write', async () => {
      await expect(
        service.createOrganization(ACTOR, draft({ capabilities: ['FREE_EVERYTHING'] })),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('activation', () => {
    it('creates all required resources in the same commit as activation and starts the trial', async () => {
      const { tenantId } = await service.createOrganization(ACTOR, draft());
      tenantIds.push(tenantId);
      const result = await service.activateOrganization(ACTOR, tenantId, 'UTC');
      expect(result.activated).toBe(true);
      expect(await warehouses(tenantId)).toBe(1);
      const row = await activated(tenantId);
      expect(row.subscription_status).toBe('TRIAL');
      expect(row.trial_started_at).not.toBeNull();
      const end = new Date(row.trial_started_at);
      end.setUTCMonth(end.getUTCMonth() + 3, 1);
      expect(row.trial_ends_at.toISOString().slice(0, 7)).toBe(end.toISOString().slice(0, 7));
      expect(await audits(tenantId, 'ORGANIZATION_ACTIVATED')).toBe(1);
    });

    it('leaves nothing active when default storage fails, and records the failure', async () => {
      const { tenantId } = await service.createOrganization(ACTOR, draft());
      tenantIds.push(tenantId);
      // Writes the storage rows, then fails: the rows must roll back with the activation.
      const failing: DefaultStorageStore = {
        ensure: async (t, ids, m) => {
          await realStore.ensure(t, ids, m);
          throw new Error('injected storage failure');
        },
      };
      const broken = new ProvisioningService(
        ds,
        () => new Date(),
        new DefaultStorageService(failing),
      );
      await expect(broken.activateOrganization(ACTOR, tenantId)).rejects.toThrow(
        'injected storage failure',
      );
      const row = await activated(tenantId);
      expect(row.activated_at).toBeNull();
      expect(row.subscription_status).toBe('PENDING');
      expect(await warehouses(tenantId)).toBe(0);
      expect(await audits(tenantId, 'ORGANIZATION_ACTIVATED')).toBe(0);
      expect(await audits(tenantId, 'PROVISIONING_FAILED')).toBe(1);
    });

    it('completes safely when the failed activation is retried', async () => {
      const { tenantId } = await service.createOrganization(ACTOR, draft());
      tenantIds.push(tenantId);
      const failing: DefaultStorageStore = {
        ensure: async () => {
          throw new Error('injected');
        },
      };
      await expect(
        new ProvisioningService(
          ds,
          () => new Date(),
          new DefaultStorageService(failing),
        ).activateOrganization(ACTOR, tenantId),
      ).rejects.toThrow();
      const retry = await service.activateOrganization(ACTOR, tenantId);
      expect(retry.activated).toBe(true);
      expect(await warehouses(tenantId)).toBe(1);
    });

    it('creates one set of storage and one activation when activations race', async () => {
      const { tenantId } = await service.createOrganization(ACTOR, draft());
      tenantIds.push(tenantId);
      const results = await Promise.allSettled(
        [1, 2, 3, 4, 5].map(() => service.activateOrganization(ACTOR, tenantId)),
      );
      expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
      expect(
        results.filter(
          (r) => r.status === 'fulfilled' && (r.value as { activated: boolean }).activated,
        ).length,
      ).toBe(1);
      expect(await warehouses(tenantId)).toBe(1);
      expect(await audits(tenantId, 'ORGANIZATION_ACTIVATED')).toBe(1);
    });

    it('does not restart the trial on repeated activation', async () => {
      const { tenantId } = await service.createOrganization(ACTOR, draft());
      tenantIds.push(tenantId);
      await service.activateOrganization(ACTOR, tenantId);
      const first = await activated(tenantId);
      await service.activateOrganization(ACTOR, tenantId);
      const second = await activated(tenantId);
      expect(second.trial_ends_at.getTime()).toBe(first.trial_ends_at.getTime());
      expect(second.trial_started_at.getTime()).toBe(first.trial_started_at.getTime());
    });
  });

  describe('invitations', () => {
    async function activatedTenant(): Promise<string> {
      const { tenantId } = await service.createOrganization(ACTOR, draft());
      tenantIds.push(tenantId);
      await service.activateOrganization(ACTOR, tenantId);
      return tenantId;
    }

    it('accepts an invitation once and creates a single account in the organisation', async () => {
      const tenantId = await activatedTenant();
      const email = `owner-${randomUUID().slice(0, 6)}@example.invalid`;
      const { token } = await service.inviteAdministrator(ACTOR, tenantId, {
        email,
        firstName: 'Synthetic',
        lastName: 'Owner',
      });
      const accepted = await service.acceptInvitation(token, 'correct horse battery');
      userIds.push(accepted.userId);
      expect(accepted.tenantId).toBe(tenantId);
      const [user] = await ds.query(`SELECT role, tenant_id FROM users WHERE id = $1`, [
        accepted.userId,
      ]);
      expect(user).toEqual({ role: 'SUPER_ADMIN', tenant_id: tenantId });
      await expect(service.acceptInvitation(token, 'correct horse battery')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('lets exactly one of several concurrent acceptances create an account', async () => {
      const tenantId = await activatedTenant();
      const email = `race-${randomUUID().slice(0, 6)}@example.invalid`;
      const { token } = await service.inviteAdministrator(ACTOR, tenantId, {
        email,
        firstName: 'Synthetic',
        lastName: 'Race',
      });
      const results = await Promise.allSettled(
        [1, 2, 3].map(() => service.acceptInvitation(token, 'correct horse battery')),
      );
      const won = results.filter((r) => r.status === 'fulfilled');
      expect(won.length).toBe(1);
      userIds.push((won[0] as PromiseFulfilledResult<{ userId: string }>).value.userId);
      const [{ n }] = await ds.query(
        `SELECT count(*)::int n FROM users WHERE tenant_id = $1 AND email = $2`,
        [tenantId, email],
      );
      expect(n).toBe(1);
    });

    it('refuses an invitation to an organisation that is not activated', async () => {
      const { tenantId } = await service.createOrganization(ACTOR, draft());
      tenantIds.push(tenantId);
      await expect(
        service.inviteAdministrator(ACTOR, tenantId, {
          email: 'x@example.invalid',
          firstName: 'A',
          lastName: 'B',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });

    it('refuses an expired invitation with the generic answer', async () => {
      const tenantId = await activatedTenant();
      const { token, invitationId } = await service
        .inviteAdministrator(ACTOR, tenantId, {
          email: `exp-${randomUUID().slice(0, 6)}@example.invalid`,
          firstName: 'A',
          lastName: 'B',
        })
        .then((r) => ({ ...r, invitationId: r.invitationId }));
      await ds.query(
        `UPDATE organization_invitations SET created_at = now() - interval '2 days', expires_at = now() - interval '1 minute' WHERE id = $1`,
        [invitationId],
      );
      await expect(service.acceptInvitation(token, 'correct horse battery')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });

    it('refuses a revoked invitation', async () => {
      const tenantId = await activatedTenant();
      const { token, invitationId } = await service.inviteAdministrator(ACTOR, tenantId, {
        email: `rev-${randomUUID().slice(0, 6)}@example.invalid`,
        firstName: 'A',
        lastName: 'B',
      });
      await service.revokeInvitation(ACTOR, invitationId, 'Synthetic revocation test');
      await expect(service.acceptInvitation(token, 'correct horse battery')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(await audits(tenantId, 'INVITATION_REVOKED')).toBe(1);
    });

    it('reissue invalidates the old token and the new one is accepted once', async () => {
      const tenantId = await activatedTenant();
      const email = `reissue-${randomUUID().slice(0, 6)}@example.invalid`;
      const first = await service.inviteAdministrator(ACTOR, tenantId, {
        email,
        firstName: 'A',
        lastName: 'B',
      });
      const second = await service.reissueInvitation(
        ACTOR,
        first.invitationId,
        'Synthetic reissue test',
      );
      await expect(
        service.acceptInvitation(first.token, 'correct horse battery'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      const accepted = await service.acceptInvitation(second.token, 'correct horse battery');
      userIds.push(accepted.userId);
      expect(await audits(tenantId, 'INVITATION_REISSUED')).toBe(1);
    });

    it('suspension is reversible and keeps the organisation row and its trial', async () => {
      const tenantId = await activatedTenant();
      const before = await activated(tenantId);
      await service.suspendOrganization(ACTOR, tenantId, 'Synthetic suspension test');
      expect(
        (await ds.query(`SELECT is_active FROM tenants WHERE id = $1`, [tenantId]))[0].is_active,
      ).toBe(false);
      await expect(service.suspendOrganization(ACTOR, tenantId, 'again')).rejects.toBeInstanceOf(
        ConflictException,
      );
      await service.reactivateOrganization(ACTOR, tenantId, 'Synthetic reactivation test');
      const after = await activated(tenantId);
      expect(after.trial_ends_at.getTime()).toBe(before.trial_ends_at.getTime());
      expect(await audits(tenantId, 'ORGANIZATION_SUSPENDED')).toBe(1);
      expect(await audits(tenantId, 'ORGANIZATION_REACTIVATED')).toBe(1);
    });
  });
});
