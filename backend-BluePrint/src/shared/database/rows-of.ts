/**
 * Rows of a raw TypeORM query. For UPDATE and DELETE the Postgres driver returns `[rows, count]`
 * instead of rows, so `result[0]` is truthy even when nothing matched and race guards never fire.
 */
export function rowsOf(result: unknown): unknown[] {
  if (!Array.isArray(result)) return [];
  const wrapped = result.length === 2 && Array.isArray(result[0]) && typeof result[1] === 'number';
  return wrapped ? (result[0] as unknown[]) : result;
}
