import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { randomUUID } from 'crypto';
import * as bcrypt from 'bcryptjs';
import { OperationalProfile } from '../domain/capability.model';
import { trialWindow } from '../domain/trial-calendar';
import {
  hashInvitationToken,
  invitationIsOpen,
  INVITATION_TTL_MS,
  newInvitationToken,
  OrganizationDraft,
  provisioningFingerprint,
  ProvisioningValidationError,
  validateInvitationEmail,
  validateOrganizationDraft,
  validatePassword,
} from '../domain/provisioning';
import { ORGANIZATION_CLOCK, Clock } from './organization.service';
import { DefaultStorageService } from './default-storage.service';

/**
 * Platform administration: creates organisations, activates them, and invites their first
 * administrator. The HTTP layer enforces the platform administrator guard. Every state change
 * writes its audit row in the same transaction as the change.
 */
@Injectable()
export class ProvisioningService {
  constructor(
    private readonly dataSource: DataSource,
    @Inject(ORGANIZATION_CLOCK) private readonly now: Clock,
    private readonly defaultStorage: DefaultStorageService,
  ) {}

  /** Idempotent: the same key with the same canonical request returns the existing organisation. */
  async createOrganization(actorId: string, draft: OrganizationDraft): Promise<{ tenantId: string; created: boolean }> {
    const v = this.validated(() => validateOrganizationDraft(draft));
    const fingerprint = provisioningFingerprint(v);
    return this.dataSource.transaction(async (m) => {
      const tenantId = randomUUID();
      // DO NOTHING on any unique key. A racing identical request waits for the winner, then reads it below.
      const inserted = await m.query(
        `INSERT INTO tenants (id, name, slug, operational_profile, industry_profile, subscription_status,
                              enabled_capabilities, provisioning_key, provisioning_fingerprint)
         VALUES ($1, $2, $3, $4, $5, 'PENDING', $6::jsonb, $7, $8)
         ON CONFLICT DO NOTHING
         RETURNING id`,
        [
          tenantId,
          v.name,
          v.slug,
          v.operationalProfile,
          v.industryProfile,
          JSON.stringify(v.capabilities),
          v.provisioningKey,
          fingerprint,
        ],
      );
      if (!inserted.length) {
        const [byKey] = await m.query(
          `SELECT id, provisioning_fingerprint FROM tenants WHERE provisioning_key = $1`,
          [v.provisioningKey],
        );
        if (byKey) {
          if (byKey.provisioning_fingerprint !== fingerprint) {
            throw new ConflictException('provisioningKey was already used for a different request');
          }
          return { tenantId: byKey.id as string, created: false };
        }
        throw new ConflictException('slug is already used by another organisation');
      }

      await this.audit(m, actorId, tenantId, 'ORGANIZATION_CREATED', null, {
        name: v.name,
        slug: v.slug,
        operationalProfile: v.operationalProfile,
        industryProfile: v.industryProfile,
        capabilities: v.capabilities,
        subscriptionStatus: 'PENDING',
      }, null);
      return { tenantId, created: true };
    });
  }

  /**
   * Activates an organisation in ONE transaction: lifecycle, trial, default storage and audit commit
   * together or not at all. A repeated call restarts no trial; it re-ensures default storage (idempotent).
   * On failure, a PROVISIONING_FAILED audit row is written in its own transaction and the error is rethrown.
   */
  async activateOrganization(
    actorId: string,
    tenantId: string,
    timeZone = 'UTC',
  ): Promise<{ activated: boolean; trialEndsAt: Date | null; operationalProfile: OperationalProfile }> {
    try {
      return await this.dataSource.transaction(async (m) => {
        const row = await this.lockTenant(m, tenantId);
        const profile = row.operational_profile as OperationalProfile;
        if (profile === OperationalProfile.MICRO) await this.defaultStorage.ensureForTenant(tenantId, m);
        if (row.activated_at) {
          return { activated: false, trialEndsAt: row.trial_ends_at as Date | null, operationalProfile: profile };
        }
        if (!row.is_active) throw new ConflictException('organisation is suspended');

        const at = this.now();
        const window = trialWindow(at, timeZone);
        await m.query(
          `UPDATE tenants
              SET activated_at = $2,
                  trial_started_at = $3,
                  trial_ends_at = $4,
                  subscription_status = 'TRIAL'
            WHERE id = $1`,
          [tenantId, at, window.trialStartedAt, window.trialEndsAt],
        );
        await this.audit(m, actorId, tenantId, 'ORGANIZATION_ACTIVATED', { activatedAt: null }, {
          activatedAt: at.toISOString(),
          trialStartsAt: window.trialStartedAt.toISOString(),
          trialEndsAt: window.trialEndsAt.toISOString(),
          timeZone,
        }, null);
        return { activated: true, trialEndsAt: window.trialEndsAt, operationalProfile: profile };
      });
    } catch (err) {
      // The failed transaction rolled back, so its audit row would be lost with it. Record the failure separately.
      if (!(err instanceof NotFoundException) && !(err instanceof ConflictException)) {
        await this.dataSource.transaction((m) =>
          this.audit(m, actorId, tenantId, 'PROVISIONING_FAILED', null, { operation: 'ACTIVATE' }, errorCategory(err)),
        );
      }
      throw err;
    }
  }

  /**
   * Issues a single-use invitation for the first organisation administrator. Returns the raw token
   * once; only its hash is stored. Nothing is emailed here: delivery is an approved out-of-band channel.
   */
  async inviteAdministrator(
    actorId: string,
    tenantId: string,
    input: { email: string; firstName: string; lastName: string },
  ): Promise<{ invitationId: string; token: string; expiresAt: Date }> {
    const email = this.validated(() => validateInvitationEmail(input.email));
    const firstName = this.nameOrThrow(input.firstName, 'firstName');
    const lastName = this.nameOrThrow(input.lastName, 'lastName');

    return this.dataSource.transaction(async (m) => {
      const tenant = await this.lockTenant(m, tenantId);
      if (!tenant.activated_at) throw new ConflictException('activate the organisation before inviting its administrator');
      if (!tenant.is_active) throw new ConflictException('organisation is not active');

      const [taken] = await m.query(`SELECT 1 FROM users WHERE tenant_id = $1 AND lower(email) = $2`, [tenantId, email]);
      if (taken) throw new ConflictException('this email already has an account in the organisation');

      const { token, tokenHash } = newInvitationToken();
      const invitationId = randomUUID();
      const createdAt = this.now();
      const expiresAt = new Date(createdAt.getTime() + INVITATION_TTL_MS);
      try {
        await m.query(
          `INSERT INTO organization_invitations
             (id, tenant_id, email, first_name, last_name, role, token_hash, expires_at, created_by, created_at)
           VALUES ($1, $2, $3, $4, $5, 'SUPER_ADMIN', $6, $7, $8, $9)`,
          [invitationId, tenantId, email, firstName, lastName, tokenHash, expiresAt, actorId, createdAt],
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw new ConflictException('an open invitation already exists for this email');
        throw err;
      }
      await this.audit(m, actorId, tenantId, 'ORG_ADMIN_INVITED', null, { invitationId, email, expiresAt: expiresAt.toISOString() }, null);
      return { invitationId, token, expiresAt };
    });
  }

  async revokeInvitation(actorId: string, invitationId: string, reason: string): Promise<void> {
    const why = this.nameOrThrow(reason, 'reason');
    await this.dataSource.transaction(async (m) => {
      // TypeORM returns [rows, rowCount] for UPDATE, so the first row sits one level deeper.
      const [[row]] = await m.query(
        `UPDATE organization_invitations SET revoked_at = $2
          WHERE id = $1 AND consumed_at IS NULL AND revoked_at IS NULL
          RETURNING tenant_id`,
        [invitationId, this.now()],
      );
      if (!row) throw new NotFoundException('invitation not found or no longer open');
      await this.audit(m, actorId, row.tenant_id as string, 'INVITATION_REVOKED', null, { invitationId }, why);
    });
  }

  /**
   * Activates the invited account. A reused, expired, revoked or unknown token gets the same answer,
   * so the response does not reveal which tokens exist. Concurrent acceptance is serialised by the row lock.
   */
  async acceptInvitation(token: string, password: string): Promise<{ tenantId: string; userId: string }> {
    this.validated(() => validatePassword(password));
    if (typeof token !== 'string' || token.length < 20 || token.length > 128) throw invalidInvitation();
    const tokenHash = hashInvitationToken(token);
    const passwordHash = await bcrypt.hash(password, 12);

    return this.dataSource.transaction(async (m) => {
      const [inv] = await m.query(
        `SELECT id, tenant_id, email, first_name, last_name, role, expires_at, consumed_at, revoked_at
           FROM organization_invitations WHERE token_hash = $1 FOR UPDATE`,
        [tokenHash],
      );
      const now = this.now();
      if (!inv || !invitationIsOpen(
        { expiresAt: new Date(inv.expires_at), consumedAt: inv.consumed_at, revokedAt: inv.revoked_at },
        now,
      )) {
        throw invalidInvitation();
      }
      const tenant = await this.lockTenant(m, inv.tenant_id as string);
      if (!tenant.activated_at || !tenant.is_active) throw invalidInvitation();

      const userId = randomUUID();
      try {
        await m.query(
          `INSERT INTO users (id, tenant_id, email, password_hash, first_name, last_name, role, is_active)
           VALUES ($1, $2, $3, $4, $5, $6, $7, true)`,
          [userId, inv.tenant_id, inv.email, passwordHash, inv.first_name, inv.last_name, inv.role],
        );
      } catch (err) {
        if (isUniqueViolation(err)) throw new ConflictException('an account with this email already exists');
        throw err;
      }
      await m.query(`UPDATE organization_invitations SET consumed_at = $2 WHERE id = $1`, [inv.id, now]);
      await this.audit(m, userId, inv.tenant_id as string, 'INVITATION_ACCEPTED', null, { invitationId: inv.id, userId }, null);
      return { tenantId: inv.tenant_id as string, userId };
    });
  }

  private async lockTenant(m: EntityManager, tenantId: string): Promise<Record<string, any>> {
    const [row] = await m.query(
      `SELECT id, is_active, activated_at, trial_ends_at, operational_profile FROM tenants WHERE id = $1 FOR UPDATE`,
      [tenantId],
    );
    if (!row) throw new NotFoundException('organisation not found');
    return row;
  }

  private async audit(
    m: EntityManager,
    actorId: string,
    tenantId: string | null,
    operation: string,
    previous: object | null,
    next: object | null,
    reason: string | null,
  ): Promise<void> {
    await m.query(
      `INSERT INTO platform_audit_log (actor_user_id, target_tenant_id, operation, previous_values, new_values, reason)
       VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6)`,
      [actorId, tenantId, operation, previous ? JSON.stringify(previous) : null, next ? JSON.stringify(next) : null, reason],
    );
  }

  private validated<T>(fn: () => T): T {
    try {
      return fn();
    } catch (err) {
      if (err instanceof ProvisioningValidationError) throw new BadRequestException(err.message);
      throw err;
    }
  }

  private nameOrThrow(value: string, field: string): string {
    const v = (value ?? '').trim();
    if (v.length < 1 || v.length > 100) throw new BadRequestException(`${field} must be 1-100 characters`);
    return v;
  }
}

function invalidInvitation(): UnauthorizedException {
  return new UnauthorizedException('This invitation is not valid. Ask your administrator for a new one.');
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

/** Category only, never the message or stack: those can contain data. */
function errorCategory(err: unknown): string {
  return err instanceof Error ? err.constructor.name : 'UNKNOWN';
}
