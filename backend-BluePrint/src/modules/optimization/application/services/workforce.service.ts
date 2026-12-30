import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  CalibratedNorm,
  DayForecast,
  Employee,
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
import { LOCAL_TODAY, SELECT_TODAY, localDay } from '../../../../shared/database/local-day';

export interface WorkloadForecast {
  warehouseId: string;
  generatedAt: string;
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
  staff: Array<{ userId: string; name: string }>;
  /** Running and planned, earliest first. */
  shifts: Array<{ id: string; userId: string; startsAt: Date; endsAt: Date }>;
  unassignedTasks: number;
  /** Assigned but not started, while the employee is not on shift. */
  offShiftTasks: number;
  /** The last 30 days, best first. */
  rating: Array<Performance & { userId: string; name: string }>;
}

interface Calibration {
  norms: Record<string, CalibratedNorm>;
  coefs: Map<string, PersonalCoefficient>;
}

const RATING_DAYS = 30;
const CALIBRATION_TTL_MS = 10 * 60_000;
const DEFAULT_IDLE_MINUTES = 15;

@Injectable()
export class WorkforceService {
  /** The live panel polls; 90 days of history must not be read on every poll. */
  private readonly cache = new Map<
    string,
    { until: number; value: Promise<Calibration & { period: Map<string, Performance> }> }
  >();

  constructor(private readonly dataSource: DataSource) {}

  async live(tenantId: string, warehouseId: string, q: LiveQueryDto = {}): Promise<WorkforceLive> {
    const params = [tenantId, warehouseId];
    const [{ norms, coefs, period }, [{ now }], staff, tasks, shifts] = await Promise.all([
      this.cachedCalibration(tenantId, warehouseId),
      this.dataSource.query(`SELECT NOW() AS now`) as Promise<Array<{ now: Date }>>,
      this.dataSource.query(
        `SELECT u.id AS "userId", u.first_name || ' ' || u.last_name AS name,
                MIN(s.starts_at) AS "shiftStart", MAX(s.ends_at) AS "shiftEnd"
         FROM users u
         JOIN employee_warehouses w
           ON w.user_id = u.id AND w.tenant_id = u.tenant_id AND w.warehouse_id = $2
         LEFT JOIN employee_shifts s
           ON s.user_id = u.id AND s.tenant_id = u.tenant_id AND s.warehouse_id = $2
          AND s.starts_at <= NOW() AND s.ends_at > NOW()
         WHERE u.tenant_id = $1 AND u.is_active = true
         GROUP BY u.id
         ORDER BY name, u.id`,
        params,
      ) as Promise<LiveEmployee[]>,
      this.dataSource.query(
        `SELECT title, type::text AS type, quantity, assigned_to AS "assignedTo", due_at AS "dueAt",
                CASE WHEN status = 'IN_PROGRESS' THEN COALESCE(started_at, updated_at) END AS "startedAt"
         FROM tasks
         WHERE tenant_id = $1 AND warehouse_id = $2 AND status IN ('PENDING','ASSIGNED','IN_PROGRESS')`,
        params,
      ) as Promise<LiveTask[]>,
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
    return {
      warehouseId,
      generatedAt: now,
      employees: liveLoad({
        now,
        idleMinutes: q.idleMinutes ?? DEFAULT_IDLE_MINUTES,
        employees: staff,
        tasks,
        finished,
        norms,
        coefficients: coefs,
      }).filter((e) => e.shiftStart || e.current),
      staff: staff.map(({ userId, name }) => ({ userId, name })),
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

  private cachedCalibration(tenantId: string, warehouseId: string) {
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

    // Running and planned shifts; a shift that began yesterday and still runs works today.
    const staff: Array<{ id: string; first_name: string; last_name: string; day: string }> =
      await this.dataSource.query(
        `SELECT DISTINCT u.id, u.first_name, u.last_name,
              to_char(GREATEST(${localDay('s.starts_at')}, ${LOCAL_TODAY}), 'YYYY-MM-DD') AS day
       FROM users u
       JOIN employee_warehouses w
         ON w.user_id = u.id AND w.tenant_id = u.tenant_id AND w.warehouse_id = $2
       JOIN employee_shifts s
         ON s.user_id = u.id AND s.tenant_id = u.tenant_id AND s.warehouse_id = $2
       WHERE u.tenant_id = $1 AND u.is_active = true
         AND s.ends_at > NOW()`,
        [tenantId, warehouseId],
      );
    const employeesOn = (day: string): Employee[] =>
      staff
        .filter((s) => s.day === day)
        .map((s) => ({ userId: s.id, name: `${s.first_name} ${s.last_name}` }));

    const [{ today }] = await this.dataSource.query(SELECT_TODAY, [tenantId]);

    return {
      warehouseId,
      generatedAt: new Date().toISOString(),
      norms,
      coefficients: [...coefs.values()],
      days: forecastWorkload({
        tasks: openTasks,
        employeesOn,
        norms,
        coefficients: coefs,
        today,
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
}
