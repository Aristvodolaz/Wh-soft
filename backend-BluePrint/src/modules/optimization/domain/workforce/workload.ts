/**
 * Workforce load forecast.
 *
 *   norm(type, q)        = a_type + b_type · q          minutes   (a: fixed set-up, b: per unit)
 *   personal coefficient = Σ fact / Σ norm over the employee's last 30 shifts
 *   projected minutes    = norm · coefficient
 *
 * The (a, b) norms are calibrated per warehouse by least-squares regression of the real
 * task durations on quantity, shrunk towards engineering defaults when data is scarce.
 */

export interface Norm {
  /** Fixed minutes per task. */
  base: number;
  /** Minutes per unit of quantity. */
  perUnit: number;
}

export type NormSource = 'REGRESSION' | 'BLENDED' | 'DEFAULT';

export interface CalibratedNorm extends Norm {
  samples: number;
  /** Coefficient of determination of the regression (null when not fitted). */
  r2: number | null;
  source: NormSource;
}

export const DEFAULT_NORMS: Record<string, Norm> = {
  PICK: { base: 1.5, perUnit: 0.4 },
  PACK: { base: 2.0, perUnit: 0.5 },
  RECEIVE: { base: 3.0, perUnit: 0.3 },
  PUT_AWAY: { base: 2.0, perUnit: 0.3 },
  TRANSFER: { base: 2.0, perUnit: 0.2 },
  COUNT: { base: 3.0, perUnit: 0.2 },
  INSPECT: { base: 4.0, perUnit: 0.3 },
  REPLENISH: { base: 3.0, perUnit: 0.2 },
  LOAD: { base: 5.0, perUnit: 0.5 },
};
const FALLBACK_NORM: Norm = { base: 3, perUnit: 0.3 };

export interface TaskObservation {
  userId: string;
  type: string;
  quantity: number | null;
  durationMin: number;
  /** Shift identifier: the day the shift began, so a night shift is one shift, e.g. '2026-03-17'. */
  shiftKey: string;
}

// ── Regression ──────────────────────────────────────────────────────────────────

export interface OlsResult {
  a: number;
  b: number;
  r2: number | null;
}

/** y = a + b·x by ordinary least squares, constrained to a ≥ 0, b ≥ 0. */
export function ols(xs: number[], ys: number[]): OlsResult {
  const n = xs.length;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i] - mx) ** 2;
    sxy += (xs[i] - mx) * (ys[i] - my);
    syy += (ys[i] - my) ** 2;
  }
  let a: number;
  let b: number;
  if (sxx < 1e-9) {
    // All quantities equal — slope unidentifiable: constant duration
    return { a: my, b: 0, r2: null };
  }
  b = sxy / sxx;
  a = my - b * mx;
  if (b < 0) {
    b = 0;
    a = my;
  } else if (a < 0) {
    // Refit through the origin
    const sxx0 = xs.reduce((s, v) => s + v * v, 0);
    b = xs.reduce((s, v, i) => s + v * ys[i], 0) / sxx0;
    a = 0;
  }
  let sse = 0;
  for (let i = 0; i < n; i++) sse += (ys[i] - (a + b * xs[i])) ** 2;
  return { a, b, r2: syy > 1e-9 ? Math.max(0, 1 - sse / syy) : null };
}

function quantile(sorted: number[], q: number): number {
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Tukey fences on duration; sanity bounds 0 < d ≤ 8 h. */
export function filterOutliers(obs: TaskObservation[]): TaskObservation[] {
  const sane = obs.filter((o) => o.durationMin > 0 && o.durationMin <= 480);
  if (sane.length < 8) return sane;
  const sorted = sane.map((o) => o.durationMin).sort((a, b) => a - b);
  const q1 = quantile(sorted, 0.25);
  const q3 = quantile(sorted, 0.75);
  const iqr = q3 - q1;
  const hi = q3 + 1.5 * iqr;
  const lo = q1 - 1.5 * iqr;
  return sane.filter((o) => o.durationMin >= lo && o.durationMin <= hi);
}

export interface CalibrationOptions {
  /** Below this many samples a type keeps its default norm. */
  minSamples: number;
  /** Shrinkage strength: weight of the regression = n / (n + k). */
  shrinkK: number;
}

export function calibrateNorms(
  observations: TaskObservation[],
  defaults: Record<string, Norm> = DEFAULT_NORMS,
  opts: Partial<CalibrationOptions> = {},
): Record<string, CalibratedNorm> {
  const { minSamples = 10, shrinkK = 20 } = opts;
  const out: Record<string, CalibratedNorm> = {};

  const types = new Set([...Object.keys(defaults), ...observations.map((o) => o.type)]);
  for (const type of types) {
    const def = defaults[type] ?? FALLBACK_NORM;
    const obs = filterOutliers(observations.filter((o) => o.type === type));
    if (obs.length < minSamples) {
      out[type] = { ...def, samples: obs.length, r2: null, source: 'DEFAULT' };
      continue;
    }
    const fit = ols(
      obs.map((o) => o.quantity ?? 1),
      obs.map((o) => o.durationMin),
    );
    const w = obs.length / (obs.length + shrinkK);
    out[type] = {
      base: w * fit.a + (1 - w) * def.base,
      perUnit: w * fit.b + (1 - w) * def.perUnit,
      samples: obs.length,
      r2: fit.r2,
      source: w > 0.5 ? 'REGRESSION' : 'BLENDED',
    };
  }
  return out;
}

export function normMinutes(
  norms: Record<string, Norm>,
  type: string,
  quantity: number | null | undefined,
): number {
  const n = norms[type] ?? FALLBACK_NORM;
  return n.base + n.perUnit * (quantity && quantity > 0 ? quantity : 1);
}

// ── Personal coefficient ────────────────────────────────────────────────────────

export interface PersonalCoefficient {
  userId: string;
  coefficient: number;
  shiftsUsed: number;
  tasksUsed: number;
}

export interface CoefficientOptions {
  shifts: number;
  /** Prior strength in “tasks”: few observations pull the coefficient towards 1. */
  priorTasks: number;
  min: number;
  max: number;
}

/** > 1 means slower than the warehouse norm, < 1 faster. */
export function personalCoefficients(
  observations: TaskObservation[],
  norms: Record<string, Norm>,
  opts: Partial<CoefficientOptions> = {},
): Map<string, PersonalCoefficient> {
  const { shifts = 30, priorTasks = 10, min = 0.5, max = 2 } = opts;
  const byUser = new Map<string, TaskObservation[]>();
  // Per type: next to many short picks every loading would look like an outlier and be thrown away.
  const types = [...new Set(observations.map((o) => o.type))];
  for (const o of types.flatMap((t) => filterOutliers(observations.filter((x) => x.type === t)))) {
    const list = byUser.get(o.userId) ?? [];
    list.push(o);
    byUser.set(o.userId, list);
  }

  const result = new Map<string, PersonalCoefficient>();
  for (const [userId, list] of byUser) {
    const lastShifts = [...new Set(list.map((o) => o.shiftKey))].sort().reverse().slice(0, shifts);
    const keep = new Set(lastShifts);
    const used = list.filter((o) => keep.has(o.shiftKey));
    const fact = used.reduce((s, o) => s + o.durationMin, 0);
    const planned = used.reduce((s, o) => s + normMinutes(norms, o.type, o.quantity), 0);
    const raw = planned > 0 ? fact / planned : 1;
    const n = used.length;
    const shrunk = (raw * n + 1 * priorTasks) / (n + priorTasks);
    result.set(userId, {
      userId,
      coefficient: Math.min(max, Math.max(min, shrunk)),
      shiftsUsed: lastShifts.length,
      tasksUsed: n,
    });
  }
  return result;
}

// ── Forecast ────────────────────────────────────────────────────────────────────

export interface OpenTask {
  id: string;
  type: string;
  quantity: number | null;
  assignedTo: string | null;
  /** Working day the task must be done by (YYYY-MM-DD); null → `today`. */
  dueDay: string | null;
}

export interface Employee {
  userId: string;
  name: string;
  /** Shift time on that day that is still ahead, minutes; a full standard shift when omitted. */
  minutes?: number;
  /** Task types this employee may finish; every type when omitted. */
  allowedTypes?: readonly string[];
}

/** Usual inflow of one task type on a day, from the history of the same weekdays. */
export interface ExpectedTasks {
  tasks: number;
  /** Average quantity of one task. */
  quantity: number;
  /** Tasks of this inflow that exist already; the tasks due that day when omitted. */
  created?: number;
}

export interface WorkloadParams {
  shiftMinutes: number;
  breakMinutes: number;
  /** Realistic share of a shift spent on tasks (walking, waiting, admin). */
  utilization: number;
  highLoadPct: number;
}

export const DEFAULT_WORKLOAD_PARAMS: WorkloadParams = {
  shiftMinutes: 480,
  breakMinutes: 45,
  utilization: 0.85,
  highLoadPct: 85,
};

export type LoadStatus = 'OK' | 'HIGH' | 'OVERLOAD';

export interface EmployeeLoad {
  userId: string;
  name: string;
  coefficient: number;
  assignedTasks: number;
  projectedMinutes: number;
  capacityMinutes: number;
  loadPct: number;
  status: LoadStatus;
  /** Recommended work for the day: own tasks plus a share of the free and the expected ones. */
  plan: Array<{ type: string; minutes: number }>;
}

export interface TypeForecast {
  /** Existing open tasks. */
  tasks: number;
  /** Tasks that usually still arrive on such a day. */
  expectedTasks: number;
  normMinutes: number;
  /** After personal coefficients. */
  minutes: number;
  /** Norm minutes the planned people cannot take: no time or no right to do this type. */
  uncoveredMinutes: number;
}

export interface DayForecast {
  day: string;
  /** Existing open tasks due that day; overdue ones and those without a date count today. */
  tasks: number;
  /** Tasks that usually still arrive on such a day; null when the history is too short to say. */
  expectedTasks: number | null;
  /** Required time at warehouse norms, minutes. */
  normMinutes: number;
  /** Required time after personal coefficients, minutes. */
  projectedMinutes: number;
  capacityMinutes: number;
  loadPct: number;
  /** Employees needed to cover projectedMinutes. */
  fteNeeded: number;
  fteAvailable: number;
  /** Whole standard shifts missing or left over against the time really planned. */
  fteShortage: number;
  fteSurplus: number;
  status: LoadStatus;
  byType: Record<string, TypeForecast>;
  employees: EmployeeLoad[];
}

function statusOf(pct: number, high: number): LoadStatus {
  return pct > 100 ? 'OVERLOAD' : pct >= high ? 'HIGH' : 'OK';
}

const r1 = (v: number): number => Math.round(v * 10) / 10;

/**
 * Who does what on a day. Everyone keeps their own tasks; the rest is given out starting with the types the
 * fewest people may do, first to people with the fewest rights, so that managers stay free for their own types.
 */
function recommend(
  team: Array<{
    userId: string;
    coefficient: number;
    capacity: number;
    allowedTypes?: readonly string[];
  }>,
  own: Map<string, Map<string, number>>,
  free: Map<string, number>,
): { plans: Map<string, Map<string, number>>; uncovered: Map<string, number> } {
  const plans = new Map(team.map((e) => [e.userId, new Map(own.get(e.userId) ?? [])]));
  const spare = new Map(
    team.map((e) => [
      e.userId,
      e.capacity - [...plans.get(e.userId)!.values()].reduce((s, m) => s + m, 0),
    ]),
  );
  const can = (e: { allowedTypes?: readonly string[] }, type: string): boolean =>
    !e.allowedTypes || e.allowedTypes.includes(type);
  const rights = (e: { allowedTypes?: readonly string[] }): number =>
    e.allowedTypes?.length ?? Infinity;
  const uncovered = new Map<string, number>();
  const order = [...free.keys()]
    .map((type) => ({ type, able: team.filter((e) => can(e, type)) }))
    .sort((a, b) => a.able.length - b.able.length || free.get(b.type)! - free.get(a.type)!);
  for (const { type, able } of order) {
    let left = free.get(type)!;
    // Whoever does this type already goes on with it: fewer switches between operations.
    able.sort(
      (a, b) =>
        Number(plans.get(b.userId)!.has(type)) - Number(plans.get(a.userId)!.has(type)) ||
        (rights(a) === rights(b) ? 0 : rights(a) - rights(b)) ||
        spare.get(b.userId)! - spare.get(a.userId)!,
    );
    for (const e of able) {
      if (left <= 0) break;
      const minutes = Math.min(left * e.coefficient, spare.get(e.userId)!);
      if (minutes <= 0) continue;
      const plan = plans.get(e.userId)!;
      plan.set(type, (plan.get(type) ?? 0) + minutes);
      spare.set(e.userId, spare.get(e.userId)! - minutes);
      left -= minutes / e.coefficient;
    }
    uncovered.set(type, Math.max(0, left));
  }
  return { plans, uncovered };
}

export function forecastWorkload(args: {
  tasks: OpenTask[];
  /** Who works on that day. */
  employeesOn: (day: string) => Employee[];
  norms: Record<string, Norm>;
  coefficients: Map<string, PersonalCoefficient>;
  today: string;
  /** Days shown even without tasks. */
  horizon?: string[];
  /** Usual inflow by type; null when the history is too short. */
  expectedOn?: (day: string) => Record<string, ExpectedTasks> | null;
  params?: Partial<WorkloadParams>;
}): DayForecast[] {
  const p = { ...DEFAULT_WORKLOAD_PARAMS, ...args.params };
  const perPersonCapacity = (p.shiftMinutes - p.breakMinutes) * p.utilization;
  // Breaks take the same share of a short shift as of a standard one.
  const capacityOf = (e: Employee): number =>
    (perPersonCapacity * (e.minutes ?? p.shiftMinutes)) / p.shiftMinutes;
  const coefOf = (id: string): number => args.coefficients.get(id)?.coefficient ?? 1;

  const days = new Map<string, OpenTask[]>((args.horizon ?? []).map((day) => [day, []]));
  for (const t of args.tasks) {
    const d = t.dueDay ?? args.today;
    const key = d < args.today ? args.today : d; // overdue work lands on today
    const list = days.get(key) ?? [];
    list.push(t);
    days.set(key, list);
  }

  const out: DayForecast[] = [];
  for (const day of [...days.keys()].sort()) {
    const tasks = days.get(day)!;
    const team = args.employeesOn(day);
    const inTeam = new Set(team.map((e) => e.userId));
    // Unassigned work is expected to be spread over the team → use its average coefficient.
    const avgCoef = team.length ? team.reduce((s, e) => s + coefOf(e.userId), 0) / team.length : 1;
    const byType: DayForecast['byType'] = {};
    const typeOf = (type: string): TypeForecast =>
      (byType[type] ??= {
        tasks: 0,
        expectedTasks: 0,
        normMinutes: 0,
        minutes: 0,
        uncoveredMinutes: 0,
      });
    const own = new Map<string, Map<string, number>>();
    const ownTasks = new Map<string, number>();
    const free = new Map<string, number>();

    for (const t of tasks) {
      const norm = normMinutes(args.norms, t.type, t.quantity);
      const proj = norm * (t.assignedTo ? coefOf(t.assignedTo) : avgCoef);
      const bt = typeOf(t.type);
      bt.tasks++;
      bt.normMinutes += norm;
      bt.minutes += proj;
      if (t.assignedTo) {
        const minutes = own.get(t.assignedTo) ?? new Map<string, number>();
        minutes.set(t.type, (minutes.get(t.type) ?? 0) + proj);
        own.set(t.assignedTo, minutes);
        ownTasks.set(t.assignedTo, (ownTasks.get(t.assignedTo) ?? 0) + 1);
      }
      // The owner does not work that day: somebody else has to take it.
      if (!t.assignedTo || !inTeam.has(t.assignedTo))
        free.set(t.type, (free.get(t.type) ?? 0) + norm);
    }

    const expected = args.expectedOn?.(day) ?? null;
    for (const [type, e] of Object.entries(expected ?? {})) {
      const more = Math.max(0, e.tasks - (e.created ?? byType[type]?.tasks ?? 0));
      if (!more) continue;
      const norm = more * normMinutes(args.norms, type, e.quantity);
      const bt = typeOf(type);
      bt.expectedTasks = more;
      bt.normMinutes += norm;
      bt.minutes += norm * avgCoef;
      free.set(type, (free.get(type) ?? 0) + norm);
    }

    const types = Object.values(byType);
    const total = (pick: (t: TypeForecast) => number): number =>
      types.reduce((s, t) => s + pick(t), 0);
    const normTotal = total((t) => t.normMinutes);
    const projTotal = total((t) => t.minutes);
    const expectedTotal = total((t) => t.expectedTasks);
    const capacity = team.reduce((s, e) => s + capacityOf(e), 0);
    const loadPct = capacity > 0 ? (projTotal / capacity) * 100 : projTotal > 0 ? Infinity : 0;
    const fteNeeded = perPersonCapacity > 0 ? projTotal / perPersonCapacity : 0;
    const fteGap = perPersonCapacity > 0 ? (projTotal - capacity) / perPersonCapacity : 0;

    const { plans, uncovered } = recommend(
      team.map((e) => ({ ...e, coefficient: coefOf(e.userId), capacity: capacityOf(e) })),
      own,
      free,
    );
    for (const [type, t] of Object.entries(byType)) {
      t.expectedTasks = r1(t.expectedTasks);
      t.normMinutes = r1(t.normMinutes);
      t.minutes = r1(t.minutes);
      t.uncoveredMinutes = r1(uncovered.get(type) ?? 0);
    }

    const employees: EmployeeLoad[] = team.map((e) => {
      const minutes = [...(own.get(e.userId)?.values() ?? [])].reduce((s, m) => s + m, 0);
      const available = capacityOf(e);
      const pct = available > 0 ? (minutes / available) * 100 : minutes > 0 ? 999 : 0;
      return {
        userId: e.userId,
        name: e.name,
        coefficient: Math.round(coefOf(e.userId) * 100) / 100,
        assignedTasks: ownTasks.get(e.userId) ?? 0,
        projectedMinutes: r1(minutes),
        capacityMinutes: r1(available),
        loadPct: r1(pct),
        status: statusOf(pct, p.highLoadPct),
        plan: [...plans.get(e.userId)!]
          .map(([type, m]) => ({ type, minutes: r1(m) }))
          .sort((a, b) => b.minutes - a.minutes),
      };
    });

    out.push({
      day,
      tasks: tasks.length,
      expectedTasks: expected && r1(expectedTotal),
      normMinutes: r1(normTotal),
      projectedMinutes: r1(projTotal),
      capacityMinutes: r1(capacity),
      loadPct: Number.isFinite(loadPct) ? r1(loadPct) : 999,
      fteNeeded: Math.round(fteNeeded * 100) / 100,
      fteAvailable: team.length,
      fteShortage: Math.max(0, Math.ceil(fteGap - 1e-9)),
      fteSurplus: Math.max(0, Math.floor(-fteGap + 1e-9)),
      status: statusOf(loadPct, p.highLoadPct),
      byType,
      employees,
    });
  }
  return out;
}
