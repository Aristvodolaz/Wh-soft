import { MAX_TASK_MINUTES } from '../../../optimization/domain/workforce/live';

/**
 * One definition of each indicator for the live panels and for the report. $1 is the tenant, $2 the warehouse;
 * `from` (included) and `to` (excluded) are timestamptz expressions. docs/implementation/KPI_DEFINITIONS.md.
 */

/** Minutes of a finished task from the start of the work, as on the employee card; NULL when they say nothing. */
export const taskMinutes = (t: string): string => {
  const took = `${t}.completed_at - COALESCE(${t}.started_at, ${t}.assigned_at)`;
  return `CASE WHEN ${took} > INTERVAL '0' AND ${took} <= INTERVAL '${MAX_TASK_MINUTES} minutes'
               THEN EXTRACT(EPOCH FROM ${took}) / 60 END`;
};

/** Share of finished tasks that were done by their due time, %. */
export const onTimePct = (t: string): string =>
  `ROUND(100.0 * COUNT(*) FILTER (WHERE ${t}.status = 'COMPLETED' AND ${t}.completed_at <= ${t}.due_at)
         / NULLIF(COUNT(*) FILTER (WHERE ${t}.status IN ('COMPLETED', 'FAILED') AND ${t}.due_at IS NOT NULL), 0), 1)`;

/**
 * Lines picked in the period and those of them with a mistake registered at any time later.
 * A line with several mistakes is one wrong line. Rounded down: 100 % means no mistakes at all.
 */
export const pickAccuracy = (from: string, to: string): string => `
  SELECT lines, wrong, TRUNC(100.0 * (lines - wrong) / NULLIF(lines, 0), 2) AS pct
  FROM (
    SELECT COUNT(DISTINCT k.order_item_id) AS lines, COUNT(DISTINCT e.order_item_id) AS wrong
    FROM order_picks k
    JOIN orders o ON o.id = k.order_id AND o.tenant_id = k.tenant_id
    LEFT JOIN pick_errors e ON e.tenant_id = k.tenant_id AND e.order_item_id = k.order_item_id
    WHERE k.tenant_id = $1 AND o.warehouse_id = $2 AND k.created_at >= ${from} AND k.created_at < ${to}
  ) c`;

/** What a movement did to the stock of the warehouse; a move between cells did nothing. */
const STOCK_CHANGE = `CASE type
  WHEN 'INBOUND' THEN CASE WHEN from_cell_id IS NULL THEN quantity ELSE 0 END
  WHEN 'OUTBOUND' THEN -quantity WHEN 'DAMAGED' THEN -quantity
  WHEN 'ADJUSTMENT' THEN COALESCE(substring(notes from 'after=(\\d+)')::int - substring(notes from 'before=(\\d+)')::int, 0)
  ELSE 0 END`;

/** Units issued / average stock; the average is half the sum of the stock at the two ends of the period. */
export const stockTurnover = (from: string, to: string): string => `
  SELECT CASE WHEN average > 0 THEN ROUND(issued / average, 2) END AS turnover
  FROM (
    SELECT m.issued, i.stock - (m.since_from + m.since_to) / 2.0 AS average
    FROM (SELECT COALESCE(SUM(quantity), 0) AS stock FROM inventory_items
          WHERE tenant_id = $1 AND warehouse_id = $2) i,
         (SELECT COALESCE(SUM(-change) FILTER (WHERE type = 'OUTBOUND' AND completed_at < ${to}), 0) AS issued,
                 COALESCE(SUM(change), 0) AS since_from,
                 COALESCE(SUM(change) FILTER (WHERE completed_at >= ${to}), 0) AS since_to
          FROM (SELECT type, completed_at, ${STOCK_CHANGE} AS change FROM inventory_movements
                WHERE tenant_id = $1 AND warehouse_id = $2 AND status = 'COMPLETED' AND completed_at >= ${from}) d) m
  ) s`;

/** Time on completed tasks inside shifts / length of the shifts until now, %. Parallel tasks count once. */
export const staffLoad = (from: string, to: string): string => `
  SELECT ROUND((100 * SUM(b.seconds) / NULLIF(SUM(l.seconds), 0))::numeric, 1) AS pct
  FROM (
    SELECT user_id, range_agg(tstzrange(GREATEST(starts_at, ${from}), LEAST(ends_at, ${to}, NOW()))) AS shift
    FROM employee_shifts
    WHERE tenant_id = $1 AND warehouse_id = $2 AND ends_at > starts_at AND ends_at > ${from}
      AND starts_at < LEAST(${to}, NOW()) AND ${from} < NOW()
    GROUP BY user_id
  ) s
  LEFT JOIN (
    SELECT t.assigned_to, range_agg(tstzrange(COALESCE(t.started_at, t.assigned_at), t.completed_at)) AS work
    FROM tasks t
    WHERE t.tenant_id = $1 AND t.warehouse_id = $2 AND t.status = 'COMPLETED' AND ${taskMinutes('t')} IS NOT NULL
      AND t.completed_at >= ${from} AND t.completed_at < ${to} + INTERVAL '${MAX_TASK_MINUTES} minutes'
    GROUP BY t.assigned_to
  ) w ON w.assigned_to = s.user_id
  CROSS JOIN LATERAL (SELECT SUM(EXTRACT(EPOCH FROM upper(r) - lower(r))) AS seconds FROM unnest(s.shift) r) l
  CROSS JOIN LATERAL (
    SELECT COALESCE(SUM(EXTRACT(EPOCH FROM upper(r) - lower(r))), 0) AS seconds FROM unnest(s.shift * w.work) r
  ) b`;

/** A cell is occupied when goods lie in it. The flag on the cell stays set after a shipment empties it. */
export const CELL_USE = `
  SELECT COUNT(*) AS total_cells, COUNT(*) FILTER (WHERE used) AS occupied_cells,
         ROUND(100.0 * COUNT(*) FILTER (WHERE used) / NULLIF(COUNT(*), 0), 2) AS utilization_pct
  FROM (
    SELECT c.id IN (SELECT cell_id FROM inventory_items
                    WHERE tenant_id = $1 AND warehouse_id = $2 AND quantity > 0 AND cell_id IS NOT NULL) AS used
    FROM cells c WHERE c.tenant_id = $1 AND c.warehouse_id = $2 AND c.is_active = true
  ) u`;
