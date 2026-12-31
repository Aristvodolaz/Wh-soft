import { EntityManager } from 'typeorm';

/**
 * Appends one platform audit row inside the caller's transaction, so it commits or rolls back with
 * the change it describes. Callers must never pass tokens, password hashes or other secrets.
 */
export async function writePlatformAudit(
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
    [
      actorId,
      tenantId,
      operation,
      previous ? JSON.stringify(previous) : null,
      next ? JSON.stringify(next) : null,
      reason,
    ],
  );
}
