import { Candidate, distributeTasks, FreeTask } from '../distribution';

// 10 minutes a task.
const norms = { PICK: { base: 10, perUnit: 0 }, COUNT: { base: 10, perUnit: 0 } };
const FLOOR = ['PICK'];
const ALL = ['PICK', 'COUNT'];
const person = (userId: string, over: Partial<Candidate> = {}): Candidate => ({
  userId,
  allowedTypes: FLOOR,
  coefficient: 1,
  queuedMinutes: 0,
  capacityMinutes: 100,
  ...over,
});
const tasks = (n: number, type = 'PICK'): FreeTask[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${type}${i}`, type, quantity: 1 }));
const counts = (list: Array<{ userId: string }>): Record<string, number> =>
  list.reduce<Record<string, number>>((s, a) => ({ ...s, [a.userId]: (s[a.userId] ?? 0) + 1 }), {});

describe('distributeTasks', () => {
  it('evens out the load, counting the work people already have', () => {
    const { assignments } = distributeTasks(
      tasks(6),
      [person('free'), person('busy', { queuedMinutes: 40 })],
      norms,
    );
    expect(counts(assignments)).toEqual({ free: 5, busy: 1 });
  });

  it('gives a slower employee fewer tasks', () => {
    const { assignments } = distributeTasks(
      tasks(9),
      [person('normal'), person('slow', { coefficient: 2 })],
      norms,
    );
    expect(counts(assignments)).toEqual({ normal: 6, slow: 3 });
  });

  it('leaves the least urgent tasks when the shift is full', () => {
    const { assignments, unassigned } = distributeTasks(
      tasks(4),
      [person('a', { capacityMinutes: 25 })],
      norms,
    );
    expect(assignments.map((a) => a.taskId)).toEqual(['PICK0', 'PICK1']);
    expect(unassigned).toEqual([
      { taskId: 'PICK2', reason: 'NO_TIME' },
      { taskId: 'PICK3', reason: 'NO_TIME' },
    ]);
  });

  it('gives a count only to a person with the right, and floor work first to workers', () => {
    const people = [person('worker'), person('manager', { allowedTypes: ALL })];
    const mixed = [...tasks(3), ...tasks(1, 'COUNT')];
    expect(counts(distributeTasks(mixed, people, norms).assignments)).toEqual({
      worker: 3,
      manager: 1,
    });
    expect(distributeTasks(tasks(1, 'COUNT'), [person('worker')], norms)).toEqual({
      assignments: [],
      unassigned: [{ taskId: 'COUNT0', reason: 'NO_RIGHT' }],
    });
    // Nobody else on shift: the manager picks too.
    expect(distributeTasks(tasks(2), [people[1]], norms).assignments).toHaveLength(2);
  });
});
