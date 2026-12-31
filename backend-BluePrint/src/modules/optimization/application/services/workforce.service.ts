import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  CalibratedNorm,
  DEFAULT_WORKLOAD_PARAMS,
  DayForecast,
  Employee,
  ExpectedTasks,
  OpenTask,
  PersonalCoefficient,
  TaskObservation,
  calibrateNorms,
  forecastWorkload,
  personalCoefficients,
} from '../../domain/workforce/workload';
import {
  EmployeeLive,
  FinishedTask,
  LiveEmployee,
  LiveTask,
  Performance,
  liveLoad,
  performance,
} from '../../domain/workforce/live';
import { LiveQueryDto, WorkloadQueryDto } from '../dto/optimization.dto';
import { AppException } from '../../../../shared/exceptions/app.exception';
import {
  LOCAL_TODAY,
  SELECT_TODAY,
  instantOf,
  localDay,
} from '../../../../shared/database/local-day';
import { TaskType } from '../../../tasks/domain/entities/task.entity';
import { canPerformTask } from '../../../tasks/application/policies/task-access.policy';

export interface WorkloadForecast {
  warehouseId: string;
  generatedAt: string;
  /** Whole weeks of history behind the expected tasks; 0 when there is not enough of it. */
  historyWeeks: number;
  norms: Record<string, CalibratedNorm>;
  coefficients: PersonalCoefficient[];
  days: DayForecast[];
}

export interface WorkforceLive {
  warehouseId: string;
  generatedAt: Date;
  /** On shift now, plus anyone working off shift. */
  employees: EmployeeLive[];
  /** Everyone who can get a shift on this warehouse. */
  staff: StaffLoad[];
  /** Running and planned, earliest first. */
  shifts: Array<{ id: string; userId: string; startsAt: Date; endsAt: Date }>;
  unassignedTasks: number;
  /** Assigned but not started, while the employee is not on shift. */
  offShiftTasks: number;
  /** The last 30 days, best first. */
  rating: Array<Performance & { userId: string; name: string }>;
}

/** What a manager needs to know about a person before giving them a task. */
export interface StaffLoad {
  userId: string;
  name: string;
  role: string;
  /** End of the running shift; null off shift. */
  shiftEnd: Date | null;
  /** Open tasks, the current one included. */
  tasks: number;
  queuedMinutes: number;
  capacityMinutes: number | null;
  loadPct: number | null;
  coefficient: number;
  /** Task types this person may finish; empty for a read-only login or no access to the warehouse. */
  allowedTypes: TaskType[];
}

interface Calibration {
  norms: Record<string, CalibratedNorm>;
  coefs: Map<string, PersonalCoefficient>;
}

interface StaffRow extends LiveEmployee {
  role: string;
  usable: boolean;
}

export interface OpenTaskRow extends LiveTask {
  id: string;
  status: string;
  priority: string;
}

const RATING_DAYS = 30;
const CALIBRATION_TTL_MS = 10 * 60_000;
const DEFAULT_IDLE_MINUTES = 15;
const FORECAST_DAYS = 7;
const DAY_MS = 86_400_000;
/** The usual inflow of a weekday is the average of the last weeks: at least two, at most four. */
const MIN_HISTORY_WEEKS = 2;
const MAX_HISTORY_WEEKS = 4;

/** Calendar arithmetic on YYYY-MM-DD, independent of any time zone. */
const addDays = (day: string, n: number): string =>
  new Date(Date.parse(day) + n * DAY_MS).toISOString().slice(0, 10);

/** Role from the task policy; a read-only login or a closed warehouse leaves nothing. */
export function allowedTaskTypes(role: string, usable: boolean): TaskType[] {
  return usable ? Object.values(TaskType).filter((type) => canPerformTask(role, type)) : [];
}

@Injectable()
export class WorkforceService {
  /** The live panel polls; 90 days of history must not be read on every poll. */
  private readonly cache = new Map<
    string,
    { until: number; value: Promise<Calibration & { period: Map<string, Performance> }> }
  >();

  constructor(private readonly dataSource: DataSource) {}

  /** People and open tasks of the warehouse now; tasks go most urgent first, as in auto-assign. */
  async snapshot(tenantId: string, warehouseId: string) {
    const params = [tenantId, warehouseId];
    const [calibration, [{ now }], staff, tasks] = await Promise.all([
      this.cachedCalibration(tenantId, warehouseId),
      this.dataSource.query(`SELECT NOW() AS now`) as Promise<Array<{ now: Date }>>,
      this.dataSource.query(
        `SELECT u.id AS "userId", u.first_name || ' ' || u.last_name AS name, u.role::text AS role,
                (u.can_write IS NOT FALSE
                 AND (u.read_warehouse_ids IS NULL OR $2::uuid = ANY(u.read_warehouse_ids))) AS usable,
                MIN(s.starts_at) AS "shiftStart", MAX(s.ends_at) AS "shiftEnd"
         FROM users u
         JOIN employee_warehouses w
           ON w.user_id = u.id AND w.tenant_id = u.tenant_id AND w.warehouse_id = $2::uuid
         LEFT JOIN employee_shifts s
           ON s.user_id = u.id AND s.tenant_id = u.tenant_id AND s.warehouse_id = $2::uuid
          AND s.starts_at <= NOW() AND s.ends_at > NOW()
         WHERE u.tenant_id = $1 AND u.is_active = true
         GROUP BY u.id
         ORDER BY name, u.id`,
        params,
      ) as Promise<StaffRow[]>,
      this.dataSource.query(
        `SELECT id, status::text AS status, priority::text AS priority,
                title, type::text AS type, quantity, assigned_to AS "assignedTo", due_at AS "dueAt",
                CASE WHEN status = 'IN_PROGRESS' THEN COALESCE(started_at, updated_at) END AS "startedAt"
         FROM tasks t
         WHERE tenant_id = $1 AND warehouse_id = $2 AND status IN ('PENDING','ASSIGNED','IN_PROGRESS')
         ORDER BY t.priority DESC, due_at NULLS LAST, created_at, id`,
        params,
      ) as Promise<OpenTaskRow[]>,
    ]);
    return { ...calibration, now, staff, tasks };
  }

  staffLoad(
    staff: StaffRow[],
    load: EmployeeLive[],
    coefs: Map<string, PersonalCoefficient>,
  ): StaffLoad[] {
    return staff.map((s, i) => ({
      userId: s.userId,
      name: s.name,
      role: s.role,
      shiftEnd: s.shiftEnd,
      tasks: load[i].queue + (load[i].current ? 1 : 0),
      queuedMinutes: load[i].queuedMinutes,
      capacityMinutes: load[i].capacityMinutes,
      loadPct: load[i].loadPct,
      coefficient: coefs.get(s.userId)?.coefficient ?? 1,
      allowedTypes: allowedTaskTypes(s.role, s.usable),
    }));
  }

  async live(tenantId: string, warehouseId: string, q: LiveQueryDto = {}): Promise<WorkforceLive> {
    const params = [tenantId, warehouseId];
    const [{ norms, coefs, period, now, staff, tasks }, shifts] = await Promise.all([
      this.snapshot(tenantId, warehouseId),
      this.dataSource.query(
        `SELECT s.id, s.user_id AS "userId", s.starts_at AS "startsAt", s.ends_at AS "endsAt"
         FROM employee_shifts s
         JOIN users u ON u.id = s.user_id AND u.tenant_id = s.tenant_id AND u.is_active = true
         WHERE s.tenant_id = $1 AND s.warehouse_id = $2 AND s.ends_at > NOW()
         ORDER BY s.starts_at, s.id`,
        params,
      ) as Promise<WorkforceLive['shifts']>,
    ]);

    const onShift = staff.filter((e) => e.shiftStart);
    const finished: FinishedTask[] = onShift.length
      ? await this.dataSource.query(
          `SELECT assigned_to AS "userId", type::text AS type, quantity,
                  COALESCE(started_at, assigned_at) AS "startedAt",
                  COALESCE(completed_at, updated_at) AS "finishedAt",
                  status = 'FAILED' AS failed, status = 'CANCELLED' AS cancelled
           FROM tasks
           WHERE tenant_id = $1 AND warehouse_id = $2
             AND (status IN ('COMPLETED','FAILED') OR (status = 'CANCELLED' AND started_at IS NOT NULL))
             AND assigned_to = ANY($3::uuid[]) AND COALESCE(completed_at, updated_at) >= $4`,
          [
            ...params,
            onShift.map((e) => e.userId),
            new Date(Math.min(...onShift.map((e) => e.shiftStart!.getTime()))),
          ],
        )
      : [];

    const working = new Set(onShift.map((e) => e.userId));
    const load = liveLoad({
      now,
      idleMinutes: q.idleMinutes ?? DEFAULT_IDLE_MINUTES,
      employees: staff.map(({ userId, name, shiftStart, shiftEnd }) => ({
        userId,
        name,
        shiftStart,
        shiftEnd,
      })),
      tasks,
      finished,
      norms,
      coefficients: coefs,
    });
    return {
      warehouseId,
      generatedAt: now,
      employees: load.filter((e) => e.shiftStart || e.current),
      staff: this.staffLoad(staff, load, coefs),
      shifts,
      unassignedTasks: tasks.filter((t) => !t.assignedTo).length,
      offShiftTasks: tasks.filter((t) => t.assignedTo && !t.startedAt && !working.has(t.assignedTo))
        .length,
      rating: staff
        .flatMap(({ userId, name }) => {
          const p = period.get(userId);
          return p ? [{ userId, name, ...p }] : [];
        })
        .sort(
          (a, b) =>
            (b.speedPct ?? 0) - (a.speedPct ?? 0) || (b.qualityPct ?? 0) - (a.qualityPct ?? 0),
        ),
    };
  }

  cachedCalibration(tenantId: string, warehouseId: string) {
    const key = `${tenantId}:${warehouseId}`;
    const hit = this.cache.get(key);
    if (hit && hit.until > Date.now()) return hit.value;
    const value = this.calibration(tenantId, warehouseId);
    this.cache.set(key, { until: Date.now() + CALIBRATION_TTL_MS, value });
    value.catch(() => this.cache.delete(key));
    return value;
  }

  private async calibration(
    tenantId: string,
    warehouseId: string,
  ): Promise<Calibration & { period: Map<string, Performance> }> {
    // History: completed tasks of the last 90 days (calibration + personal coefficients)
    const history: Array<{
      assigned_to: string;
      type: string;
      quantity: number | null;
      minutes: string;
      shift: string;
      recent: boolean;
    }> = await this.dataSource.query(
      `
        SELECT assigned_to, type::text AS type, quantity,
               EXTRACT(EPOCH FROM (completed_at - COALESCE(started_at, assigned_at))) / 60.0 AS minutes,
               to_char(${localDay(`COALESCE((
                 SELECT MIN(s.starts_at) FROM employee_shifts s
                 WHERE s.tenant_id = t.tenant_id AND s.user_id = t.assigned_to AND s.warehouse_id = t.warehouse_id
                   AND s.starts_at <= t.completed_at AND s.ends_at > t.completed_at
               ), completed_at)`)}, 'YYYY-MM-DD') AS shift,
               completed_at >= NOW() - make_interval(days => $3) AS recent
        FROM tasks t
        WHERE tenant_id = $1 AND warehouse_id = $2 AND status = 'COMPLETED'
          AND assigned_to IS NOT NULL AND completed_at IS NOT NULL
          AND COALESCE(started_at, assigned_at) IS NOT NULL
          AND completed_at >= NOW() - INTERVAL '90 days'
        `,
      [tenantId, warehouseId, RATING_DAYS],
    );
    const observations: TaskObservation[] = history.map((h) => ({
      userId: h.assigned_to,
      type: h.type,
      quantity: h.quantity,
      durationMin: Number(h.minutes),
      shiftKey: h.shift,
    }));

    const norms = calibrateNorms(observations);
    const coefs = personalCoefficients(observations, norms);

    const failed: Array<{ userId: string; count: number }> = await this.dataSource.query(
      `SELECT assigned_to AS "userId", COUNT(*)::int AS count
       FROM tasks
       WHERE tenant_id = $1 AND warehouse_id = $2 AND status = 'FAILED' AND assigned_to IS NOT NULL
         AND updated_at >= NOW() - make_interval(days => $3)
       GROUP BY assigned_to`,
      [tenantId, warehouseId, RATING_DAYS],
    );
    const failures = new Map(failed.map((f) => [f.userId, f.count]));
    const recent = new Map<string, TaskObservation[]>([...failures.keys()].map((id) => [id, []]));
    observations.forEach((o, i) => {
      if (!history[i].recent) return;
      const list = recent.get(o.userId);
      if (list) list.push(o);
      else recent.set(o.userId, [o]);
    });
    const period = new Map(
      [...recent].map(([id, list]) => [id, performance(list, failures.get(id) ?? 0, norms)]),
    );
    return { norms, coefs, period };
  }

  async forecast(
    tenantId: string,
    warehouseId: string,
    q: WorkloadQueryDto = {},
  ): Promise<WorkloadForecast> {
    if (
      (q.breakMinutes ?? DEFAULT_WORKLOAD_PARAMS.breakMinutes) >=
      (q.shiftMinutes ?? DEFAULT_WORKLOAD_PARAMS.shiftMinutes)
    ) {
      throw AppException.unprocessable('Перерывы не могут занимать всю смену');
    }
    const { norms, coefs } = await this.calibration(tenantId, warehouseId);

    const open: Array<{
      id: string;
      type: string;
      quantity: number | null;
      assigned_to: string | null;
      due_day: string | null;
    }> = await this.dataSource.query(
      `
        SELECT id, type::text AS type, quantity, assigned_to,
               to_char(${localDay('due_at')}, 'YYYY-MM-DD') AS due_day
        FROM tasks
        WHERE tenant_id = $1 AND warehouse_id = $2 AND status IN ('PENDING','ASSIGNED','IN_PROGRESS')
        `,
      [tenantId, warehouseId],
    );
    const openTasks: OpenTask[] = open.map((o) => ({
      id: o.id,
      type: o.type,
      quantity: o.quantity,
      assignedTo: o.assigned_to,
      dueDay: o.due_day,
    }));

    // Shift time still ahead; a shift that began yesterday and still runs works today. Overlaps count once.
    const staff: Array<{
      id: string;
      name: string;
      role: string;
      usable: boolean;
      day: string;
      minutes: number;
    }> = await this.dataSource.query(
      `WITH planned AS (
         SELECT s.user_id, GREATEST(${localDay('s.starts_at')}, ${LOCAL_TODAY}) AS day,
                range_agg(tstzrange(GREATEST(s.starts_at, NOW()), s.ends_at)) AS hours
         FROM employee_shifts s
         WHERE s.tenant_id = $1 AND s.warehouse_id = $2::uuid AND s.ends_at > NOW()
         GROUP BY 1, 2
       )
       SELECT u.id, u.first_name || ' ' || u.last_name AS name, u.role::text AS role,
              (u.can_write IS NOT FALSE
               AND (u.read_warehouse_ids IS NULL OR $2::uuid = ANY(u.read_warehouse_ids))) AS usable,
              to_char(p.day, 'YYYY-MM-DD') AS day,
              (SELECT SUM(EXTRACT(EPOCH FROM upper(h) - lower(h)))::float / 60 FROM unnest(p.hours) h) AS minutes
       FROM planned p
       JOIN users u ON u.id = p.user_id AND u.tenant_id = $1 AND u.is_active = true
       JOIN employee_warehouses w
         ON w.user_id = u.id AND w.tenant_id = u.tenant_id AND w.warehouse_id = $2::uuid
       ORDER BY name, u.id`,
      [tenantId, warehouseId],
    );
    const employeesOn = (day: string): Employee[] =>
      staff
        .filter((s) => s.day === day)
        .map((s) => ({
          userId: s.id,
          name: s.name,
          minutes: s.minutes,
          allowedTypes: allowedTaskTypes(s.role, s.usable),
        }));

    const [{ today }] = await this.dataSource.query(SELECT_TODAY, [tenantId]);
    const { weeks, expectedOn } = await this.usualInflow(tenantId, warehouseId, today);

    return {
      warehouseId,
      generatedAt: new Date().toISOString(),
      historyWeeks: weeks,
      norms,
      coefficients: [...coefs.values()],
      days: forecastWorkload({
        tasks: openTasks,
        employeesOn,
        norms,
        coefficients: coefs,
        today,
        horizon: Array.from({ length: FORECAST_DAYS }, (_, i) => addDays(today, i)),
        expectedOn,
        params: Object.fromEntries(
          Object.entries({
            shiftMinutes: q.shiftMinutes,
            breakMinutes: q.breakMinutes,
            utilization: q.utilization,
          }).filter(([, v]) => v !== undefined),
        ),
      }),
    };
  }

  /** Average tasks created on the same weekday of the last whole weeks, by type. */
  private async usualInflow(
    tenantId: string,
    warehouseId: string,
    today: string,
  ): Promise<{ weeks: number; expectedOn: (day: string) => Record<string, ExpectedTasks> | null }> {
    const from = `(${LOCAL_TODAY} - ${MAX_HISTORY_WEEKS * 7})::timestamp`;
    const [[{ first }], rows]: [
      Array<{ first: string | null }>,
      Array<{ day: string; type: string; tasks: number; units: number }>,
    ] = await Promise.all([
      this.dataSource.query(
        `SELECT to_char(${localDay('MIN(created_at)')}, 'YYYY-MM-DD') AS first
         FROM tasks WHERE tenant_id = $1 AND warehouse_id = $2`,
        [tenantId, warehouseId],
      ),
      this.dataSource.query(
        `SELECT to_char(${localDay('created_at')}, 'YYYY-MM-DD') AS day, type::text AS type,
                COUNT(*)::int AS tasks, SUM(GREATEST(COALESCE(quantity, 1), 1))::float AS units
         FROM tasks
         WHERE tenant_id = $1 AND warehouse_id = $2 AND created_at >= ${instantOf(from)}
           AND status <> 'CANCELLED'
         GROUP BY 1, 2`,
        [tenantId, warehouseId],
      ),
    ]);
    const known = first ? (Date.parse(today) - Date.parse(first)) / DAY_MS : 0;
    const weeks = Math.min(MAX_HISTORY_WEEKS, Math.floor(known / 7));
    if (weeks < MIN_HISTORY_WEEKS) return { weeks: 0, expectedOn: () => null };

    const byDay = new Map<string, typeof rows>();
    for (const row of rows) byDay.set(row.day, [...(byDay.get(row.day) ?? []), row]);
    const createdToday = new Map((byDay.get(today) ?? []).map((r) => [r.type, r.tasks]));
    return {
      weeks,
      expectedOn: (day) => {
        const sum: Record<string, { tasks: number; units: number }> = {};
        // The same weekday before today: for a day of the next week the nearest one is this week's.
        const back = Math.floor((Date.parse(day) - Date.parse(today)) / DAY_MS / 7) + 1;
        for (let w = 0; w < weeks; w++)
          for (const r of byDay.get(addDays(day, -7 * (back + w))) ?? []) {
            const total = (sum[r.type] ??= { tasks: 0, units: 0 });
            total.tasks += r.tasks;
            total.units += r.units;
          }
        return Object.fromEntries(
          Object.entries(sum).map(([type, { tasks, units }]) => [
            type,
            {
              tasks: tasks / weeks,
              quantity: units / tasks,
              created: day === today ? (createdToday.get(type) ?? 0) : undefined,
            },
          ]),
        );
      },
    };
  }
}
