export interface Sql {
  query(text: string, params?: unknown[]): Promise<unknown[]>;
}

export interface OutboxRow {
  id: string;
  tenantId: string;
  type: string;
  aggregateId: string;
  payload: Record<string, unknown>;
  occurredAt: string;
}

export interface EventCursor {
  at: string | null;
  id: string | null;
}

export interface WireEvent {
  id: string;
  type: string;
  payload: Record<string, unknown>;
  tenantId: string;
  timestamp: string;
}

export function outboxId(input: { type: string; aggregateId: string; occurredAt: string }): string {
  return `${input.type}|${input.aggregateId}|${input.occurredAt}`;
}

/** The caller's transaction owns the insert. A rollback removes the event. */
export async function enqueueEvent(sql: Sql, row: OutboxRow): Promise<void> {
  await sql.query(
    `INSERT INTO domain_outbox (id, tenant_id, type, aggregate_id, payload, occurred_at)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)
     ON CONFLICT (id) DO NOTHING`,
    [
      row.id,
      row.tenantId,
      row.type,
      row.aggregateId,
      JSON.stringify(row.payload ?? {}),
      row.occurredAt,
    ],
  );
}

/** Every replica reads the same committed log from its own cursor. */
export async function readCommitted(
  sql: Sql,
  cursor: EventCursor,
  limit = 100,
): Promise<OutboxRow[]> {
  const rows = await sql.query(
    `SELECT id, tenant_id AS "tenantId", type, aggregate_id AS "aggregateId", payload, occurred_at AS "occurredAt"
     FROM domain_outbox
     WHERE ($1::timestamptz IS NULL OR occurred_at > $1::timestamptz OR (occurred_at = $1::timestamptz AND id > $2))
     ORDER BY occurred_at, id
     LIMIT $3`,
    [cursor.at, cursor.id, limit],
  );
  return rows.map(asRow);
}

/** A reconnecting client only receives its own tenant. */
export async function eventsForTenant(
  sql: Sql,
  tenantId: string,
  cursor: EventCursor,
  limit = 100,
): Promise<WireEvent[]> {
  const rows = await sql.query(
    `SELECT id, tenant_id AS "tenantId", type, aggregate_id AS "aggregateId", payload, occurred_at AS "occurredAt"
     FROM domain_outbox
     WHERE tenant_id = $1
       AND ($2::timestamptz IS NULL OR occurred_at > $2::timestamptz OR (occurred_at = $2::timestamptz AND id > $3))
     ORDER BY occurred_at, id
     LIMIT $4`,
    [tenantId, cursor.at, cursor.id, limit],
  );
  return rows.map(asRow).map(toWire);
}

export function toWire(row: OutboxRow): WireEvent {
  return {
    id: row.id,
    type: row.type,
    payload: row.payload,
    tenantId: row.tenantId,
    timestamp: row.occurredAt,
  };
}

export function deliverToTenant(
  clients: Array<{ tenantId?: string; emit: (event: string, payload: WireEvent) => void }>,
  row: OutboxRow,
): number {
  const wire = toWire(row);
  let n = 0;
  for (const client of clients) {
    if (client.tenantId !== row.tenantId) continue;
    client.emit('event', wire);
    n += 1;
  }
  return n;
}

/** Deliver newly committed rows to this process's sockets and return the cursor to store. */
export async function relayOnce(
  sql: Sql,
  clients: Array<{ tenantId?: string; emit: (event: string, payload: WireEvent) => void }>,
  cursor: EventCursor,
): Promise<EventCursor> {
  const rows = await readCommitted(sql, cursor);
  for (const row of rows) deliverToTenant(clients, row);
  const last = rows[rows.length - 1];
  return last ? { at: last.occurredAt, id: last.id } : cursor;
}

function asRow(raw: unknown): OutboxRow {
  const row = raw as Record<string, unknown>;
  const payload = row.payload;
  const occurredAt =
    row.occurredAt instanceof Date ? row.occurredAt.toISOString() : String(row.occurredAt);
  return {
    id: String(row.id),
    tenantId: String(row.tenantId),
    type: String(row.type),
    aggregateId: String(row.aggregateId),
    payload:
      typeof payload === 'string'
        ? (JSON.parse(payload) as Record<string, unknown>)
        : ((payload as Record<string, unknown>) ?? {}),
    occurredAt,
  };
}
