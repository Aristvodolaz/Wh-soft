import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Role } from '../../../../shared/types/role.enum';
import { UserSession } from '../../domain/entities/user-session.entity';

/** Everything one request needs to know about its caller, read live from the database. */
export interface OpenAccess {
  email: string | null;
  role: Role;
  can_write: boolean | null;
  read_warehouse_ids: string[] | null;
  subscription_status: string;
  trial_ends_at: Date | null;
  license_ends_at: Date | null;
  is_active: boolean;
  activated_at: Date | null;
  plan_modules: string[] | null;
  /** Always false while TWO_FACTOR_REQUIRED is off. */
  two_factor_missing?: boolean;
}

export interface NewSession {
  id: string;
  tenantId: string;
  userId: string;
  refreshHash: string;
  expiresAt: Date;
  pin: boolean;
}

@Injectable()
export class SessionRepository {
  constructor(
    @InjectRepository(UserSession)
    private readonly repo: Repository<UserSession>,
  ) {}

  async create(input: NewSession): Promise<void> {
    await this.repo.insert({
      id: input.id,
      tenantId: input.tenantId,
      userId: input.userId,
      refreshHash: input.refreshHash,
      previousRefreshHash: null,
      expiresAt: input.expiresAt,
      rotatedAt: null,
      revokedAt: null,
      pin: input.pin,
    });
  }

  async findById(id: string): Promise<UserSession | null> {
    return this.repo.findOne({ where: { id } });
  }

  /** Null unless the session is open and its user and organisation are active. One query, no cache. */
  async findOpenAccess(sid: string, userId: string, tenantId: string): Promise<OpenAccess | null> {
    const rows: OpenAccess[] = await this.repo.query(
      `/* prepared */ SELECT u.email, u.role, u.can_write, u.read_warehouse_ids,
              t.subscription_status, t.trial_ends_at, t.license_ends_at, t.is_active, t.activated_at, t.plan_modules,
              $4::boolean AND (u.role = 'SUPER_ADMIN' OR EXISTS (
                SELECT 1 FROM platform_admins pa WHERE pa.user_id = u.id AND pa.revoked_at IS NULL
              )) AND NOT EXISTS (
                SELECT 1 FROM user_two_factor f WHERE f.user_id = u.id AND f.enabled_at IS NOT NULL
              ) AS two_factor_missing
       FROM user_sessions s
       JOIN users u ON u.id = s.user_id AND u.tenant_id = $3 AND u.is_active
       JOIN tenants t ON t.id = u.tenant_id AND t.is_active
       WHERE s.id = $1 AND s.user_id = $2 AND s.revoked_at IS NULL AND s.expires_at > now()`,
      [sid, userId, tenantId, process.env.TWO_FACTOR_REQUIRED === 'true'],
    );
    return rows[0] ?? null;
  }

  /**
   * Swap the refresh hash only if the presented hash is still current.
   * The UPDATE is the compare-and-swap. Postgres returns [rows, rowCount] for UPDATE.
   */
  async rotate(
    id: string,
    oldHash: string,
    newHash: string,
    expiresAt: Date,
    pin: boolean,
  ): Promise<boolean> {
    const raw: unknown = await this.repo.query(
      `UPDATE "user_sessions"
       SET "previous_refresh_hash" = "refresh_hash",
           "refresh_hash" = $1,
           "expires_at" = $2,
           "rotated_at" = now(),
           "pin" = $5
       WHERE "id" = $3
         AND "refresh_hash" = $4
         AND "revoked_at" IS NULL
         AND "expires_at" > now()`,
      [newHash, expiresAt, id, oldHash, pin],
    );
    const affected = Array.isArray(raw) ? Number(raw[1] ?? 0) : 0;
    return affected > 0;
  }

  async revoke(id: string): Promise<void> {
    await this.repo.update({ id }, { revokedAt: new Date() });
  }
}
