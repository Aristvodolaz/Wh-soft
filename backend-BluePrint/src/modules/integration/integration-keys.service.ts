import { createHash, randomBytes } from 'crypto';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { runAsSystem } from '../../shared/database/tenant-context';
import { AppException } from '../../shared/exceptions/app.exception';

export interface KeyAccess {
  id: string;
  tenant_id: string;
  can_write: boolean;
  subscription_status: string;
  trial_ends_at: Date | null;
  license_ends_at: Date | null;
  is_active: boolean;
  activated_at: Date | null;
}

const MAX_ACTIVE_KEYS = 20;
const hash = (key: string) => createHash('sha256').update(key).digest('hex');

/** The key has 256 random bits, so a plain fast hash is enough: there is nothing to guess. */
@Injectable()
export class IntegrationKeysService {
  constructor(private readonly db: DataSource) {}

  list(tenantId: string) {
    return this.db.query(
      `SELECT id, name, key_prefix AS "keyPrefix", can_write AS "canWrite", created_at AS "createdAt",
              last_used_at AS "lastUsedAt", revoked_at AS "revokedAt"
         FROM integration_keys WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 100`,
      [tenantId],
    );
  }

  /** The key itself is returned only here. */
  async create(tenantId: string, userId: string, name: string, canWrite: boolean) {
    const key = `inv_${randomBytes(32).toString('base64url')}`;
    return this.db.transaction(async (m) => {
      await m.query(`SELECT 1 FROM tenants WHERE id = $1 FOR NO KEY UPDATE`, [tenantId]);
      const [{ n }] = await m.query(
        `SELECT count(*)::int AS n FROM integration_keys WHERE tenant_id = $1 AND revoked_at IS NULL`,
        [tenantId],
      );
      if (n >= MAX_ACTIVE_KEYS)
        throw AppException.conflict(
          `Не больше ${MAX_ACTIVE_KEYS} действующих ключей. Отзовите лишние.`,
        );
      const [row] = await m.query(
        `INSERT INTO integration_keys (tenant_id, name, key_hash, key_prefix, can_write, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, name, key_prefix AS "keyPrefix", can_write AS "canWrite", created_at AS "createdAt"`,
        [tenantId, name, hash(key), key.slice(0, 10), canWrite, userId],
      );
      return { ...row, key };
    });
  }

  async revoke(tenantId: string, id: string): Promise<void> {
    const [rows] = await this.db.query(
      `UPDATE integration_keys SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1 AND tenant_id = $2 RETURNING id`,
      [id, tenantId],
    );
    if (!rows.length) throw AppException.notFound('Integration key', id);
  }

  /** The organisation is not known until the key is found, so this one lookup sees all of them. */
  async findAccess(key: string): Promise<KeyAccess | null> {
    if (!/^inv_[A-Za-z0-9_-]{43}$/.test(key)) return null;
    return runAsSystem(async () => {
      const [row] = await this.db.query(
        `SELECT k.id, k.tenant_id, k.can_write, t.subscription_status, t.trial_ends_at, t.license_ends_at, t.is_active, t.activated_at
           FROM integration_keys k JOIN tenants t ON t.id = k.tenant_id
          WHERE k.key_hash = $1 AND k.revoked_at IS NULL`,
        [hash(key)],
      );
      if (!row) return null;
      // Once a minute is enough to see that a key is alive, and does not turn every read into a write.
      await this.db.query(
        `UPDATE integration_keys SET last_used_at = now()
          WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')`,
        [row.id],
      );
      return row;
    });
  }
}
