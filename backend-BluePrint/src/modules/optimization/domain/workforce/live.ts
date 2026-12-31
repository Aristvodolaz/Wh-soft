import {
  DEFAULT_WORKLOAD_PARAMS,
  Norm,
  PersonalCoefficient,
  TaskObservation,
  normMinutes,
} from './workload';

/** Who is doing what right now, and who needs the manager's attention. */

export type LoadAlert = 'OVERLOAD' | 'UNDERLOAD' | 'IDLE';

export interface LiveTask {
  title: string;
  type: string;
  quantity: number | null;
  assignedTo: string | null;
  /** Null until the employee takes the task. */
  startedAt: Date | null;
  dueAt: Date | null;
}

export interface LiveEmployee {
  userId: string;
  name: string;
  shiftStart: Date | null;
  shiftEnd: Date | null;
}

export interface FinishedTask {
  userId: string;
  type: string;
  quantity: number | null;
  startedAt: Date | null;
  finishedAt: Date;
  failed: boolean;
  /** Cancelled while being done: the employee was busy until then, but it is neither done nor failed. */
  cancelled?: boolean;
}

export interface Performance {
  completed: number;
  failed: number;
  /** Completed tasks with a usable duration: factMinutes, normMinutes and speedPct come from them. */
  timed: number;
  factMinutes: number;
  normMinutes: number;
  /** Norm / fact, %: above 100 is faster than the warehouse norm. Null without timed tasks. */
  speedPct: number | null;
  /** Completed / (completed + failed), %. */
  qualityPct: number | null;
}

export interface EmployeeLive {
  userId: string;
  name: string;
  shiftStart: Date | null;
  shiftEnd: Date | null;
  current: { title: string; type: string; minutes: number; normMinutes: number } | null;
  queue: number;
  /** Minutes the open tasks still need, at this employee's pace. */
  queuedMinutes: number;
  /** Working minutes left before the shift ends. Null off shift. */
  capacityMinutes: number | null;
  /** Work due before the shift ends against the working time left, %. Null off shift. */
  loadPct: number | null;
  /** Minutes without a task in progress; null while working or off shift. */
  idleMinutes: number | null;
  alerts: LoadAlert[];
  shift: Performance;
}

const UNDERLOAD_PCT = 50;
/** Do not call the last minutes of a shift "underload". */
const MIN_SPARE_MINUTES = 30;
/** A task left open overnight says nothing about speed (same bound as norm calibration). */
export const MAX_TASK_MINUTES = 480;

const minutesBetween = (from: Date, to: Date): number => (to.getTime() - from.getTime()) / 60_000;

export function performance(
  done: Array<Pick<TaskObservation, 'type' | 'quantity' | 'durationMin'>>,
  failed: number,
  norms: Record<string, Norm>,
): Performance {
  const timed = done.filter((t) => t.durationMin > 0 && t.durationMin <= MAX_TASK_MINUTES);
  const fact = timed.reduce((s, t) => s + t.durationMin, 0);
  const norm = timed.reduce((s, t) => s + normMinutes(norms, t.type, t.quantity), 0);
  const total = done.length + failed;
  return {
    completed: done.length,
    failed,
    timed: timed.length,
    factMinutes: Math.round(fact),
    normMinutes: Math.round(norm),
    speedPct: fact > 0 ? Math.round((norm / fact) * 100) : null,
    qualityPct: total > 0 ? Math.round((done.length / total) * 100) : null,
  };
}

export function liveLoad(args: {
  now: Date;
  idleMinutes: number;
  employees: LiveEmployee[];
  tasks: LiveTask[];
  finished: FinishedTask[];
  norms: Record<string, Norm>;
  coefficients: Map<string, PersonalCoefficient>;
}): EmployeeLive[] {
  const { now, norms } = args;
  return args.employees.map((e) => {
    const own = args.tasks.filter((t) => t.assignedTo === e.userId);
    const current = own
      .filter((t) => t.startedAt)
      .sort((a, b) => b.startedAt!.getTime() - a.startedAt!.getTime())[0];
    const coefficient = args.coefficients.get(e.userId)?.coefficient ?? 1;
    const remaining = (t: LiveTask): number =>
      Math.max(
        0,
        normMinutes(norms, t.type, t.quantity) * coefficient -
          (t.startedAt ? minutesBetween(t.startedAt, now) : 0),
      );
    const finished = e.shiftStart
      ? args.finished.filter((f) => f.userId === e.userId && f.finishedAt >= e.shiftStart!)
      : [];

    const queued = own.reduce((s, t) => s + remaining(t), 0);
    let capacityMinutes: number | null = null;
    let loadPct: number | null = null;
    let idleMinutes: number | null = null;
    const alerts: LoadAlert[] = [];
    if (e.shiftStart && e.shiftEnd) {
      const capacity = minutesBetween(now, e.shiftEnd) * DEFAULT_WORKLOAD_PARAMS.utilization;
      capacityMinutes = Math.max(0, Math.floor(capacity));
      const due = own
        .filter((t) => !t.dueAt || t.dueAt <= e.shiftEnd!)
        .reduce((s, t) => s + remaining(t), 0);
      loadPct = capacity > 0 ? Math.min(999, Math.round((due / capacity) * 100)) : 0;
      if (due > capacity) alerts.push('OVERLOAD');
      else if (queued < (capacity * UNDERLOAD_PCT) / 100 && capacity - queued >= MIN_SPARE_MINUTES)
        alerts.push('UNDERLOAD');
      if (!current) {
        const last = Math.max(
          e.shiftStart.getTime(),
          ...finished.map((f) => f.finishedAt.getTime()),
        );
        idleMinutes = Math.floor(minutesBetween(new Date(last), now));
        if (idleMinutes >= args.idleMinutes) alerts.push('IDLE');
      }
    }

    return {
      ...e,
      current: current
        ? {
            title: current.title,
            type: current.type,
            minutes: Math.floor(minutesBetween(current.startedAt!, now)),
            normMinutes: Math.round(normMinutes(norms, current.type, current.quantity)),
          }
        : null,
      queue: own.length - (current ? 1 : 0),
      queuedMinutes: Math.round(queued),
      capacityMinutes,
      loadPct,
      idleMinutes,
      alerts,
      shift: performance(
        finished
          .filter((f) => !f.failed && !f.cancelled)
          .map((f) => ({
            type: f.type,
            quantity: f.quantity,
            durationMin: f.startedAt ? minutesBetween(f.startedAt, f.finishedAt) : 0,
          })),
        finished.filter((f) => f.failed).length,
        norms,
      ),
    };
  });
}
