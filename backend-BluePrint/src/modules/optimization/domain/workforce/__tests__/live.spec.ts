import { FinishedTask, LiveTask, liveLoad, performance } from '../live';

const now = new Date('2026-12-24T12:00:00Z');
const at = (minutes: number): Date => new Date(now.getTime() + minutes * 60_000);
const norms = { PICK: { base: 0, perUnit: 1 } }; // 1 minute per unit
const task = (quantity: number, over: Partial<LiveTask> = {}): LiveTask => ({
  title: 'T',
  type: 'PICK',
  quantity,
  assignedTo: 'a',
  startedAt: null,
  dueAt: null,
  ...over,
});
const done = (from: number, to: number, over: Partial<FinishedTask> = {}): FinishedTask => ({
  userId: 'a',
  type: 'PICK',
  quantity: 10,
  startedAt: at(from),
  finishedAt: at(to),
  failed: false,
  ...over,
});
// 240 minutes left × 0.85 = 204 working minutes
const run = (
  tasks: LiveTask[],
  opts: { finished?: FinishedTask[]; end?: number; onShift?: boolean; coefficient?: number } = {},
) =>
  liveLoad({
    now,
    idleMinutes: 15,
    employees: [
      {
        userId: 'a',
        name: 'A',
        shiftStart: opts.onShift === false ? null : at(-120),
        shiftEnd: opts.onShift === false ? null : at(opts.end ?? 240),
      },
    ],
    tasks,
    finished: opts.finished ?? [],
    norms,
    coefficients: new Map([
      ['a', { userId: 'a', coefficient: opts.coefficient ?? 1, shiftsUsed: 1, tasksUsed: 1 }],
    ]),
  })[0];

describe('liveLoad', () => {
  it('is calm when the work fits, and counts only what is left of the current task', () => {
    const e = run([task(100, { startedAt: at(-40) }), task(60)]);
    expect(e).toMatchObject({ queue: 1, idleMinutes: null, alerts: [], loadPct: 59 }); // 60 + 60 of 204
    expect(e.current).toMatchObject({ minutes: 40, normMinutes: 100 });
  });

  it('warns about overload with the personal coefficient, ignoring work due after the shift', () => {
    const started = task(10, { startedAt: at(-1) });
    expect(run([started, task(150)]).alerts).toEqual([]);
    expect(run([started, task(150)], { coefficient: 1.5 }).alerts).toEqual(['OVERLOAD']);
    expect(run([started, task(300, { dueAt: at(1000) })]).alerts).toEqual([]);
  });

  it('warns about underload, but not in the last minutes of the shift', () => {
    const started = task(10, { startedAt: at(-1) });
    expect(run([started]).alerts).toEqual(['UNDERLOAD']);
    expect(run([started], { end: 30 }).alerts).toEqual([]);
  });

  it('counts idle time from the shift start or the last finished task', () => {
    expect(run([task(150)])).toMatchObject({ idleMinutes: 120, alerts: ['IDLE'] });
    expect(run([task(150)], { finished: [done(-30, -14)] })).toMatchObject({
      idleMinutes: 14,
      alerts: [],
    });
    expect(run([task(150)], { finished: [done(-30, -15, { failed: true })] }).alerts).toEqual([
      'IDLE',
    ]);
  });

  it('shows a person working off shift without load warnings', () => {
    expect(run([task(500, { startedAt: at(-5) })], { onShift: false })).toMatchObject({
      loadPct: null,
      idleMinutes: null,
      alerts: [],
      current: { minutes: 5 },
    });
  });

  it('compares fact with norm for this shift only', () => {
    const e = run([], {
      finished: [done(-60, -40), done(-30, -20, { failed: true }), done(-300, -200)],
    });
    expect(e.shift).toEqual({
      completed: 1,
      failed: 1,
      timed: 1,
      factMinutes: 20,
      normMinutes: 10,
      speedPct: 50,
      qualityPct: 50,
    });
  });
});

describe('performance', () => {
  it('has no speed or quality without data, and ignores a task left open overnight', () => {
    expect(performance([], 0, norms)).toMatchObject({ speedPct: null, qualityPct: null });
    const list = [
      { type: 'PICK', quantity: 10, durationMin: 8 },
      { type: 'PICK', quantity: 10, durationMin: 900 },
    ];
    expect(performance(list, 0, norms)).toMatchObject({ completed: 2, speedPct: 125 });
  });
});
