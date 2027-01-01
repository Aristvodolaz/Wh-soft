import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { isEmployeeVisible } from '../../../../shared/tenant/employee-visibility';
import { LOCAL_TODAY, instantOf, localDay } from '../../../../shared/database/local-day';
import { Performance, performance } from '../../domain/workforce/live';
import { CalibratedNorm } from '../../domain/workforce/workload';
import { WorkforceService } from './workforce.service';

/** Fewer timed tasks than this say nothing about a person's speed: the value is null, not a guess. */
export const MIN_TIMED_TASKS = 5;
const WEEKS = 12;

interface Result extends Performance {
  /** Average minutes of one task and the norm for the same tasks; null below MIN_TIMED_TASKS. */
  avgMinutes: number | null;
  avgNormMinutes: number | null;
}

interface CardShift {
  id: string;
  startsAt: Date;
  endsAt: Date;
}

export interface EmployeeCard {
  userId: string;
  name: string;
  role: string;
  isActive: boolean;
  /** The organization's zone: shifts are shown in it. */
  timeZone: string;
  /** Warehouses the login may open; null = all. Only those the reader may see too. */
  access: Array<{ id: string; name: string }> | null;
  /** Warehouses where the person gets tasks and shifts. */
  attached: Array<{ id: string; name: string }>;
  minTimedTasks: number;
  days: number;
  total: Result;
  /** Operations of the person's terminal the server refused, over all warehouses; null for a reader limited to some. */
  rejectedOperations: number | null;
  /** > 1 is slower than the norm. Null without enough tasks. */
  coefficient: { value: number; shiftsUsed: number; tasksUsed: number } | null;
  byType: Array<Result & { type: string }>;
  /** Weeks of the organization's calendar, Monday first, oldest first. */
  weeks: Array<Result & { week: string }>;
  currentShift: (CardShift & Result) | null;
  nextShift: CardShift | null;
  shifts: Array<CardShift & Result>;
}

interface TaskRow {
  type: string;
  quantity: number | null;
  minutes: number | null;
  failed: boolean;
  finishedAt: Date;
  week: string;
  inPeriod: boolean;
}

function resultOf(tasks: TaskRow[], norms: Record<string, CalibratedNorm>): Result {
  const done = tasks.filter((t) => !t.failed);
  const p = performance(
    done.map((t) => ({ ...t, durationMin: t.minutes ?? 0 })),
    tasks.length - done.length,
    norms,
  );
  const enough = p.timed >= MIN_TIMED_TASKS;
  const average = (minutes: number): number | null =>
    enough ? Math.round((minutes / p.timed) * 10) / 10 : null;
  return {
    ...p,
    speedPct: enough ? p.speedPct : null,
    avgMinutes: average(p.factMinutes),
    avgNormMinutes: average(p.normMinutes),
  };
}

@Injectable()
export class EmployeeCardService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly workforce: WorkforceService,
  ) {}

  async card(
    tenantId: string,
    warehouseId: string,
    userId: string,
    days = 30,
    /** Warehouses the reader may see; null = all. */
    allowed: string[] | null = null,
  ): Promise<EmployeeCard> {
    const [user]: Array<{
      name: string;
      role: string;
      isActive: boolean;
      timeZone: string;
      readIds: string[] | null;
      attachedIds: string[];
    }> = await this.dataSource.query(
      `SELECT u.first_name || ' ' || u.last_name AS name, u.role::text AS role, u.is_active AS "isActive",
              t.time_zone AS "timeZone", u.read_warehouse_ids AS "readIds",
              ARRAY(SELECT w.warehouse_id FROM employee_warehouses w
                    WHERE w.tenant_id = u.tenant_id AND w.user_id = u.id) AS "attachedIds"
       FROM users u JOIN tenants t ON t.id = u.tenant_id
       WHERE u.tenant_id = $1 AND u.id = $2`,
      [tenantId, userId],
    );
    if (!user || !isEmployeeVisible(allowed, user)) throw AppException.notFound('Employee', userId);

    const params = [tenantId, warehouseId, userId];
    const from = instantOf(`(${LOCAL_TODAY} - ($4::int - 1))::timestamp`);
    const finished = `COALESCE(completed_at, updated_at)`;
    const week = (at: string): string => `to_char(date_trunc('week', ${at}), 'YYYY-MM-DD')`;
    const [{ norms, coefs }, warehouses, tasks, weeks, shifts, [{ rejected }]] = await Promise.all([
      this.workforce.cachedCalibration(tenantId, warehouseId),
      this.dataSource.query(
        `SELECT id, name FROM warehouses
         WHERE tenant_id = $1 AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[])) ORDER BY name, id`,
        [tenantId, allowed],
      ) as Promise<Array<{ id: string; name: string }>>,
      this.dataSource.query(
        `SELECT type::text AS type, quantity, status = 'FAILED' AS failed, ${finished} AS "finishedAt",
                (EXTRACT(EPOCH FROM (completed_at - COALESCE(started_at, assigned_at))) / 60)::float AS minutes,
                ${week(localDay(finished))} AS week, ${finished} >= ${from} AS "inPeriod"
         FROM tasks
         WHERE tenant_id = $1 AND warehouse_id = $2 AND assigned_to = $3 AND status IN ('COMPLETED','FAILED')
           AND ${finished} >= NOW() - INTERVAL '91 days'`,
        [...params, days],
      ) as Promise<TaskRow[]>,
      this.dataSource.query(
        `SELECT ${week(`${LOCAL_TODAY} - 7 * n`)} AS week FROM generate_series($2::int - 1, 0, -1) n`,
        [tenantId, WEEKS],
      ) as Promise<Array<{ week: string }>>,
      this.dataSource.query(
        `SELECT id, starts_at AS "startsAt", ends_at AS "endsAt",
                starts_at > NOW() AS planned, ends_at > NOW() AND starts_at <= NOW() AS running
         FROM employee_shifts
         WHERE tenant_id = $1 AND warehouse_id = $2 AND user_id = $3 AND ends_at >= ${from}
         ORDER BY starts_at DESC, id`,
        [...params, days],
      ) as Promise<Array<CardShift & { planned: boolean; running: boolean }>>,
      this.dataSource.query(
        `SELECT COUNT(*)::int AS rejected FROM sync_operations
         WHERE tenant_id = $1 AND user_id = $2 AND status = 'REJECTED'
           AND created_at >= ${instantOf(`(${LOCAL_TODAY} - ($3::int - 1))::timestamp`)}`,
        [tenantId, userId, days],
      ) as Promise<Array<{ rejected: number }>>,
    ]);

    const inPeriod = tasks.filter((t) => t.inPeriod);
    const withResult = ({ id, startsAt, endsAt }: CardShift): CardShift & Result => ({
      id,
      startsAt,
      endsAt,
      ...resultOf(
        tasks.filter((t) => t.finishedAt >= startsAt && t.finishedAt <= endsAt),
        norms,
      ),
    });
    const running = shifts.find((s) => s.running);
    const next = shifts.filter((s) => s.planned).pop();
    const coefficient = coefs.get(userId);
    return {
      userId,
      name: user.name,
      role: user.role,
      isActive: user.isActive,
      timeZone: user.timeZone,
      access: user.readIds && warehouses.filter((w) => user.readIds!.includes(w.id)),
      attached: warehouses.filter((w) => user.attachedIds.includes(w.id)),
      minTimedTasks: MIN_TIMED_TASKS,
      days,
      total: resultOf(inPeriod, norms),
      rejectedOperations: allowed ? null : rejected,
      coefficient:
        coefficient && coefficient.tasksUsed >= MIN_TIMED_TASKS
          ? {
              value: Math.round(coefficient.coefficient * 100) / 100,
              shiftsUsed: coefficient.shiftsUsed,
              tasksUsed: coefficient.tasksUsed,
            }
          : null,
      byType: [...new Set(inPeriod.map((t) => t.type))]
        .map((type) => ({
          type,
          ...resultOf(
            inPeriod.filter((t) => t.type === type),
            norms,
          ),
        }))
        .sort((a, b) => b.completed - a.completed),
      weeks: weeks.map(({ week: monday }) => ({
        week: monday,
        ...resultOf(
          tasks.filter((t) => t.week === monday),
          norms,
        ),
      })),
      currentShift: running ? withResult(running) : null,
      nextShift: next ? { id: next.id, startsAt: next.startsAt, endsAt: next.endsAt } : null,
      shifts: shifts.filter((s) => !s.planned && !s.running).map(withResult),
    };
  }
}
