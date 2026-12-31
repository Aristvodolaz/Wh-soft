/**
 * Calendar days of the organization (tenants.time_zone), not of the database server, whose zone is UTC in Docker.
 * SQL fragments; $1 of the statement must be the tenant id.
 */
const ZONE = `(SELECT time_zone FROM tenants WHERE id = $1)`;

/** Local wall-clock time of a timestamptz expression. */
export const localTime = (at: string): string => `((${at}) AT TIME ZONE ${ZONE})`;
/** The instant of a local wall-clock time; keeps an index on the compared column usable. */
export const instantOf = localTime;
/** Local calendar day of a timestamptz expression. */
export const localDay = (at: string): string => `${localTime(at)}::date`;
export const LOCAL_TODAY = localDay('NOW()');
export const SELECT_TODAY = `SELECT to_char(${LOCAL_TODAY}, 'YYYY-MM-DD') AS today`;
