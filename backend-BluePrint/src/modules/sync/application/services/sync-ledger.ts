import { createHash } from 'crypto';
import { HttpException } from '@nestjs/common';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { ruMessage } from '../../../../shared/exceptions/ru-message';
import { Sql } from '../../../inventory/application/services/stock-move';

/** Ninety days covers a long offline window and a late retry of the same op id. */
export const LEDGER_RETENTION_MS = 90 * 24 * 3_600_000;
export const LEDGER_LEASE_MS = 30_000;

export function hashBody(input: { type: string; occurredAt: string; payload: unknown }): string {
  const payload = JSON.stringify(sortValue(input.payload));
  return createHash('sha256').update(`${input.type}|${input.occurredAt}|${payload}`).digest('hex');
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = sortValue((value as Record<string, unknown>)[key]);
        return acc;
      }, {});
  }
  return value;
}

export interface LedgerResult {
  opId: string;
  outcome: 'APPLIED' | 'DUPLICATE' | 'REJECTED' | 'IN_FLIGHT' | 'RETRY';
  result?: unknown;
  error?: { code: string; message: string };
}

/** Claim, effect, and stored result share the caller's transaction. */
export async function claimAndApply(
  sql: Sql,
  input: {
    tenantId: string;
    opId: string;
    deviceId: string;
    userId: string;
    type: string;
    occurredAt: string;
    hash: string;
  },
  effect: () => Promise<unknown>,
): Promise<LedgerResult> {
  const leaseUntil = new Date(Date.now() + LEDGER_LEASE_MS).toISOString();
  const claimed = (await sql.query(
    `INSERT INTO sync_operations
       (tenant_id, op_id, device_id, user_id, type, status, client_created_at, body_hash, lease_until)
     VALUES ($1, $2, $3, $4, $5, 'PROCESSING', $6, $7, $8)
     ON CONFLICT (tenant_id, op_id) DO NOTHING
     RETURNING id`,
    [
      input.tenantId,
      input.opId,
      input.deviceId,
      input.userId,
      input.type,
      input.occurredAt,
      input.hash,
      leaseUntil,
    ],
  )) as Array<{ id: string }>;
  if (!claimed.length) return replayOrTakeover(sql, input, effect);
  return runEffect(sql, input, effect);
}

async function replayOrTakeover(
  sql: Sql,
  input: { tenantId: string; opId: string; userId: string; hash: string },
  effect: () => Promise<unknown>,
): Promise<LedgerResult> {
  const rows = (await sql.query(
    `SELECT status, response, user_id, body_hash, lease_until
     FROM sync_operations WHERE tenant_id = $1 AND op_id = $2`,
    [input.tenantId, input.opId],
  )) as Array<{
    status: string;
    response: Record<string, unknown> | null;
    user_id: string;
    body_hash: string | null;
    lease_until: Date | string | null;
  }>;
  const row = rows[0];
  if (!row)
    return { opId: input.opId, outcome: 'RETRY', error: { code: 'TRANSIENT', message: 'Retry' } };
  if (row.user_id !== input.userId) {
    return {
      opId: input.opId,
      outcome: 'REJECTED',
      error: { code: 'CONFLICT', message: 'Operation id belongs to another user' },
    };
  }
  if (row.body_hash && row.body_hash !== input.hash) {
    return {
      opId: input.opId,
      outcome: 'REJECTED',
      error: { code: 'CONFLICT', message: 'Operation id was used with a different payload' },
    };
  }
  const lease = row.lease_until ? new Date(row.lease_until).getTime() : 0;
  if (row.status === 'PROCESSING' && lease < Date.now()) {
    const taken = (await sql.query(
      `UPDATE sync_operations SET lease_until = $3
       WHERE tenant_id = $1 AND op_id = $2 AND status = 'PROCESSING'
         AND (lease_until IS NULL OR lease_until < now())
       RETURNING id`,
      [input.tenantId, input.opId, new Date(Date.now() + LEDGER_LEASE_MS).toISOString()],
    )) as Array<{ id: string }>;
    if (!taken.length) return { opId: input.opId, outcome: 'IN_FLIGHT' };
    return runEffect(sql, input, effect);
  }
  if (row.status === 'PROCESSING') return { opId: input.opId, outcome: 'IN_FLIGHT' };
  const outcome = row.status === 'REJECTED' ? 'REJECTED' : 'DUPLICATE';
  return { opId: input.opId, outcome, ...(row.response ?? {}) } as LedgerResult;
}

async function runEffect(
  sql: Sql,
  input: { tenantId: string; opId: string },
  effect: () => Promise<unknown>,
): Promise<LedgerResult> {
  // A refused effect may have written something before it threw: undo that, keep the ledger row.
  await sql.query('SAVEPOINT sync_effect');
  try {
    const result = await effect();
    await sql.query(
      `UPDATE sync_operations SET status = $3, response = $4::jsonb WHERE tenant_id = $1 AND op_id = $2`,
      [input.tenantId, input.opId, 'APPLIED', JSON.stringify({ result })],
    );
    return { opId: input.opId, outcome: 'APPLIED', result };
  } catch (thrown) {
    // IV002: the cell guard of the database refused the goods. Repeating the operation would never help.
    const error =
      (thrown as { code?: unknown } | null)?.code === 'IV002'
        ? AppException.unprocessable((thrown as Error).message)
        : thrown;
    if (!(error instanceof HttpException)) throw error;
    await sql.query('ROLLBACK TO SAVEPOINT sync_effect');
    const body = error.getResponse() as { code?: string; message?: string | string[] };
    const stored = {
      error: {
        code: body.code ?? `HTTP_${error.getStatus()}`,
        message: Array.isArray(body.message)
          ? body.message.join('; ')
          : ruMessage(body.message ?? error.message),
      },
    };
    await sql.query(
      `UPDATE sync_operations SET status = $3, response = $4::jsonb WHERE tenant_id = $1 AND op_id = $2`,
      [input.tenantId, input.opId, 'REJECTED', JSON.stringify(stored)],
    );
    return { opId: input.opId, outcome: 'REJECTED', error: stored.error };
  }
}

/**
 * Cross-tenant by design (maintenance job). Count of rows a dead owner left in PROCESSING.
 * Read-only on purpose: the next claim of the same (tenant, op id) takes the row over and finishes
 * the effect inside that tenant's own transaction. Returns a number only, never row data.
 */
export async function recoverExpiredLeases(sql: Sql): Promise<number> {
  const rows = (await sql.query(
    `SELECT count(*)::int AS n FROM sync_operations
     WHERE status = 'PROCESSING' AND (lease_until IS NULL OR lease_until < now())`,
  )) as Array<{ n: number | string }>;
  return Number(rows[0]?.n ?? 0);
}

/**
 * Cross-tenant by design (maintenance job). Drops only finished rows older than the offline
 * retention window, at most `limit` per call. PROCESSING rows and young rows of any tenant stay.
 * The CTE keeps the result a plain SELECT row whatever the driver does with DELETE.
 */
export async function purgeExpiredLedger(
  sql: Sql,
  now = new Date(),
  limit = 1000,
): Promise<number> {
  const cutoff = new Date(now.getTime() - LEDGER_RETENTION_MS).toISOString();
  const rows = (await sql.query(
    `WITH gone AS (
       DELETE FROM sync_operations WHERE id IN (
         SELECT id FROM sync_operations
         WHERE status IN ('APPLIED', 'REJECTED') AND created_at < $1
         ORDER BY created_at LIMIT $2
         FOR UPDATE SKIP LOCKED)
       RETURNING 1)
     SELECT count(*)::int AS n FROM gone`,
    [cutoff, limit],
  )) as Array<{ n: number | string }>;
  return Number(rows[0]?.n ?? 0);
}
