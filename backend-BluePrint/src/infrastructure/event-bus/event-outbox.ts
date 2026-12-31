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

export interface EventRecipient {
  tenantId?: string;
  /** Same meaning as users.read_warehouse_ids: null means every warehouse, [] means none. */
  readWarehouses?: string[] | null;
}

/** Own organisation only. A user limited to some warehouses gets no event that names no warehouse. */
export function mayReceive(
  client: EventRecipient,
  event: { tenantId: string; payload?: Record<string, unknown> },
): boolean {
  if (!client.tenantId || client.tenantId !== event.tenantId) return false;
  return (
    !client.readWarehouses || client.readWarehouses.includes(String(event.payload?.warehouseId))
  );
}

export function deliverToTenant(
  clients: Iterable<EventRecipient & { emit: (event: string, payload: WireEvent) => void }>,
  row: OutboxRow,
): number {
  const wire = toWire(row);
  let n = 0;
  for (const client of clients) {
    if (!mayReceive(client, row)) continue;
    client.emit('event', wire);
    n += 1;
  }
  return n;
}

/** Newest committed row, so a starting relay does not replay the whole log to live sockets. */
export async function latestCursor(sql: Sql): Promise<EventCursor> {
  const rows = await sql.query(
    `SELECT id, occurred_at AS "occurredAt" FROM domain_outbox ORDER BY occurred_at DESC, id DESC LIMIT 1`,
  );
  const last = rows[0] as { id: unknown; occurredAt: unknown } | undefined;
  if (!last) return { at: null, id: null };
  const at =
    last.occurredAt instanceof Date ? last.occurredAt.toISOString() : String(last.occurredAt);
  return { at, id: String(last.id) };
}

/** Deliver newly committed rows to this process's sockets and return the cursor to store. */
export async function relayOnce(
  sql: Sql,
  clients: Iterable<EventRecipient & { emit: (event: string, payload: WireEvent) => void }>,
  cursor: EventCursor,
  options: { limit?: number; skip?: (id: string) => boolean } = {},
): Promise<EventCursor> {
  const rows = await readCommitted(sql, cursor, options.limit);
  const list = Array.from(clients);
  for (const row of rows) if (!options.skip?.(row.id)) deliverToTenant(list, row);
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
