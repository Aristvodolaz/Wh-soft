import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Role } from '../../../../shared/types/role.enum';
import { User } from '../../domain/entities/user.entity';

@Injectable()
export class UserRepository {
  constructor(
    @InjectRepository(User)
    private readonly repo: Repository<User>,
  ) {}

  /** Look up an active user by email within a specific tenant. */
  async findByEmail(email: string, tenantId: string): Promise<User | null> {
    return this.repo.findOne({
      where: { email: email.toLowerCase(), tenantId, isActive: true },
    });
  }

  /** Tenant-scoped lookup by primary key. */
  async findById(id: string, tenantId: string): Promise<User | null> {
    return this.repo.findOne({ where: { id, tenantId } });
  }

  /** Users of a tenant, the active ones unless asked otherwise. */
  async findAllByTenant(tenantId: string, includeInactive = false): Promise<User[]> {
    return this.repo.find({ where: includeInactive ? { tenantId } : { tenantId, isActive: true } });
  }

  /** Warehouses each employee is attached to. */
  async attachedWarehouses(tenantId: string): Promise<Map<string, string[]>> {
    const rows: Array<{ id: string; ids: string[] }> = await this.repo.query(
      `SELECT user_id AS id, array_agg(warehouse_id) AS ids FROM employee_warehouses WHERE tenant_id = $1 GROUP BY user_id`,
      [tenantId],
    );
    return new Map(rows.map((r) => [r.id, r.ids]));
  }

  /** Active users filtered by role for a tenant. */
  async findByRole(tenantId: string, role: Role): Promise<User[]> {
    return this.repo.find({ where: { tenantId, role, isActive: true } });
  }

  async save(user: User): Promise<User> {
    return this.repo.save(user);
  }

  /** Stamp last_login_at without loading the full entity. */
  async updateLastLogin(userId: string): Promise<void> {
    await this.repo.update({ id: userId }, { lastLoginAt: new Date() });
  }

  async clearLoginAttempts(userId: string): Promise<void> {
    await this.repo.update({ id: userId }, { failedLoginAttempts: 0, loginLockedUntil: null });
  }

  /** Counts in the database, so parallel guesses cannot overwrite each other's count. An expired lock starts anew. */
  async recordLoginFailure(userId: string, maxAttempts: number, lockMs: number): Promise<void> {
    await this.repo.query(
      `UPDATE users u
          SET failed_login_attempts = n.attempts,
              login_locked_until = CASE WHEN n.attempts >= $2 THEN now() + $3 * interval '1 millisecond' END
         FROM (SELECT id, CASE WHEN login_locked_until <= now() THEN 1 ELSE failed_login_attempts + 1 END AS attempts
                 FROM users WHERE id = $1 FOR UPDATE) n
        WHERE u.id = n.id`,
      [userId, maxAttempts, lockMs],
    );
  }

  /**
   * Store or clear the hashed refresh token.
   * Pass null to invalidate all sessions (logout / revoke).
   */
  async updateRefreshTokenHash(userId: string, hash: string | null): Promise<void> {
    await this.repo.update({ id: userId }, { refreshTokenHash: hash });
  }

  async existsByEmail(email: string, tenantId: string): Promise<boolean> {
    const count = await this.repo.count({
      where: { email: email.toLowerCase(), tenantId },
    });
    return count > 0;
  }
}
