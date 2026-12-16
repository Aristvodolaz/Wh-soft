export interface MovementCursorRow {
  id: string;
  createdAt: Date | string;
}

export interface MovementCursor {
  createdAt: string;
  id: string;
}

/** Newer rows first. Equal timestamps break ties by id descending, matching uuid order. */
export function movementSortDesc(a: MovementCursorRow, b: MovementCursorRow): number {
  const at = new Date(a.createdAt).getTime();
  const bt = new Date(b.createdAt).getTime();
  if (at !== bt) return bt - at;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

export function encodeMovementCursor(row: MovementCursorRow): string {
  return `${new Date(row.createdAt).toISOString()}|${row.id}`;
}

export function decodeMovementCursor(cursor: string): MovementCursor {
  const split = cursor.indexOf('|');
  const createdAt = split > 0 ? cursor.slice(0, split) : '';
  const id = split > 0 ? cursor.slice(split + 1) : '';
  if (!id || Number.isNaN(Date.parse(createdAt))) {
    throw new Error('Invalid movement cursor');
  }
  return { createdAt: new Date(createdAt).toISOString(), id };
}

/** True when the row belongs on a later page than this cursor. */
export function isAfterMovementCursor(row: MovementCursorRow, cursor: string): boolean {
  const parsed = decodeMovementCursor(cursor);
  const rowAt = new Date(row.createdAt).getTime();
  const cursorAt = Date.parse(parsed.createdAt);
  if (rowAt !== cursorAt) return rowAt < cursorAt;
  return row.id < parsed.id;
}

export function pageMovements<T extends MovementCursorRow>(
  rows: T[],
  limit: number,
): { items: T[]; nextCursor: string | null } {
  const sorted = [...rows].sort(movementSortDesc);
  const items = sorted.slice(0, limit);
  const last = items[items.length - 1];
  const nextCursor = sorted.length > limit && last ? encodeMovementCursor(last) : null;
  return { items, nextCursor };
}

export interface ListQuery {
  cursor?: string;
  limit?: number;
  search?: string;
}

export function clampPageLimit(limit?: number): number {
  if (!Number.isInteger(limit)) return 50;
  return Math.min(100, Math.max(1, limit as number));
}

export function includesTerm(
  term: string | undefined,
  values: Array<string | null | undefined>,
): boolean {
  const needle = term?.trim().toLowerCase();
  if (!needle) return true;
  return values.some((value) => (value ?? '').toLowerCase().includes(needle));
}

/** One envelope for growing lists. Search, then the createdAt/id cursor. */
export function sliceList<T extends MovementCursorRow>(
  rows: T[],
  query: ListQuery = {},
  matches?: (row: T) => boolean,
): { items: T[]; nextCursor: string | null } {
  if (query.cursor) decodeMovementCursor(query.cursor);
  const filtered = matches ? rows.filter(matches) : rows;
  const window = query.cursor
    ? filtered.filter((row) => isAfterMovementCursor(row, query.cursor as string))
    : filtered;
  return pageMovements(window, clampPageLimit(query.limit));
}

/** Throws when a response is missing a field the client contract requires. */
export function assertDtoShape(value: unknown, required: string[], label: string): void {
  if (!value || typeof value !== 'object') {
    throw new Error(`${label} DTO mismatch: not an object`);
  }
  for (const key of required) {
    if (!(key in (value as Record<string, unknown>))) {
      throw new Error(`${label} DTO mismatch: missing ${key}`);
    }
  }
}
