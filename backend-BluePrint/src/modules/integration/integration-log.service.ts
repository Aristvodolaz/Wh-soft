import { createHash } from 'crypto';
import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { runAsTenant } from '../../shared/database/tenant-context';

const KEEP_DAYS = 90;

export interface LoggedRequest {
  method: string;
  route?: { path?: string };
  url: string;
  body?: unknown;
  params?: Record<string, string>;
}

/**
 * Exchange journal. Kept: what was called, the order number or the fingerprint of the SKU list, the answer.
 * Never kept: the key, the body, customer names and notes. A successful read is not a row: polling would
 * drown the errors, and `last_used_at` of the key shows that it lives.
 */
@Injectable()
export class IntegrationLogService {
  private readonly logger = new Logger(IntegrationLogService.name);

  constructor(private readonly db: DataSource) {}

  /** Called when the answer is ready. A failure here must not change that answer. */
  async write(
    access: { id: string; tenant_id: string },
    request: LoggedRequest,
    status: number,
    answer: unknown,
    durationMs: number,
  ): Promise<void> {
    const failed = status >= 400;
    if (request.method === 'GET' && !failed) return;
    const { reference, items } = describe(request);
    const operation = `${request.method} ${path(request)}`.slice(0, 32);
    const { code, message } = (failed ? answer : {}) as { code?: unknown; message?: unknown };
    try {
      await runAsTenant(access.tenant_id, async () => {
        await this.db.query(
          `INSERT INTO integration_log (tenant_id, key_id, operation, reference, items, status, code, message, duration_ms)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            access.tenant_id,
            access.id,
            operation,
            reference,
            items,
            status,
            text(code, 64),
            text(Array.isArray(message) ? message.join('; ') : message, 500),
            Math.round(durationMs),
          ],
        );
        // The same order or the same goods went through: earlier errors about them are settled.
        if (!failed && reference)
          await this.db.query(
            `UPDATE integration_log SET resolved_at = now()
              WHERE tenant_id = $1 AND operation = $2 AND reference = $3 AND status >= 400 AND resolved_at IS NULL`,
            [access.tenant_id, operation, reference],
          );
        await this.db.query(
          `DELETE FROM integration_log WHERE tenant_id = $1 AND created_at < now() - make_interval(days => $2)`,
          [access.tenant_id, KEEP_DAYS],
        );
      });
    } catch (err) {
      this.logger.warn(`journal row was not written: ${(err as Error).message}`);
    }
  }

  /** Newest first. `before` is the id of the last row of the previous page. */
  list(tenantId: string, q: { errors?: string; before?: string; limit?: number }) {
    return this.db.query(
      `SELECT l.id, l.created_at AS "createdAt", k.name AS "keyName", l.operation, l.reference, l.items, l.status,
              l.code, l.message, l.duration_ms AS "durationMs", l.resolved_at AS "resolvedAt"
         FROM integration_log l LEFT JOIN integration_keys k ON k.id = l.key_id
        WHERE l.tenant_id = $1 AND ($2::bigint IS NULL OR l.id < $2)
          AND ($3::boolean IS NOT TRUE OR (l.status >= 400 AND l.resolved_at IS NULL))
        ORDER BY l.id DESC LIMIT $4`,
      [tenantId, q.before ?? null, q.errors === 'true', q.limit ?? 50],
    );
  }
}

const path = (r: LoggedRequest) =>
  (r.route?.path ?? r.url.split('?')[0]).replace(/^.*\/integration\//, '');

const text = (value: unknown, max: number) =>
  typeof value === 'string' ? value.replace(/\0/g, '').slice(0, max) : null;

/** The body has not been validated when the request is refused, so nothing about its shape is assumed. */
function describe({ body, params }: LoggedRequest): {
  reference: string | null;
  items: number | null;
} {
  const { number, items } = (body ?? {}) as { number?: unknown; items?: unknown };
  const list = Array.isArray(items) ? items : null;
  const order = text(number ?? params?.number, 100)?.toUpperCase();
  if (order) return { reference: order, items: list?.length ?? null };
  if (!list) return { reference: null, items: null };
  const skus = list
    .map((i) =>
      String(i?.sku ?? '')
        .trim()
        .toUpperCase(),
    )
    .sort();
  const print = createHash('sha256').update(JSON.stringify(skus)).digest('hex').slice(0, 12);
  return { reference: `goods-${print}`, items: list.length };
}
