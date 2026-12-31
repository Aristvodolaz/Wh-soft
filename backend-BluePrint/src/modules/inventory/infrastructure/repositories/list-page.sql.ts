import { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import {
  clampPageLimit,
  decodeMovementCursor,
  ListQuery,
  MovementCursor,
} from '../../application/services/movement-page';

/**
 * SQL twin of `sliceList`: the database returns one page plus one row, not the whole table.
 * `sliceList` still builds the envelope, so both must sort alike: milliseconds (a JS Date
 * holds no microseconds), then id. Keep `at` equal to the indexes of migration 060.
 */
export function limitToListPage<T extends ObjectLiteral>(
  qb: SelectQueryBuilder<T>,
  query: ListQuery,
  searchColumns: string[] = [],
): SelectQueryBuilder<T> {
  const at = `date_trunc('milliseconds', "${qb.alias}"."created_at" AT TIME ZONE 'UTC')`;
  const id = `"${qb.alias}"."id"`;

  const needle = query.search?.trim().toLowerCase();
  if (needle && searchColumns.length > 0) {
    // ICU: lower() of a database with the "C" locale does not touch Cyrillic letters. It is also most of the
    // cost of the search, so numbers, SKUs and barcodes (ASCII) are compared without it.
    // eslint-disable-next-line no-control-regex
    const collation = /^[\x00-\x7f]*$/.test(needle) ? 'C' : 'und-x-icu';
    const matches = searchColumns.map(
      (column) => `strpos(lower(${column} COLLATE "${collation}"), :listNeedle) > 0`,
    );
    qb.andWhere(`(${matches.join(' OR ')})`, { listNeedle: needle });
  }

  const cursor = readCursor(query.cursor);
  if (cursor) {
    const cursorAt = `CAST(:listAt AS timestamptz) AT TIME ZONE 'UTC'`;
    qb.andWhere(
      `${at} <= ${cursorAt} AND (${at} < ${cursorAt} OR ${id}::text COLLATE "C" < :listId)`,
      { listAt: cursor.createdAt, listId: cursor.id },
    );
  }
  return qb
    .comment('prepared') // see TenantClient
    .orderBy(at, 'DESC')
    .addOrderBy(id, 'DESC')
    .limit(clampPageLimit(query.limit) + 1);
}

/** A malformed cursor is reported by `sliceList`, which the services already turn into a 422. */
function readCursor(cursor?: string): MovementCursor | null {
  try {
    return cursor ? decodeMovementCursor(cursor) : null;
  } catch {
    return null;
  }
}
