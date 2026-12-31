import { Norm, normMinutes } from './workload';

/** Proposal: who should take the free tasks of a warehouse. Nothing is assigned here. */

export interface FreeTask {
  id: string;
  type: string;
  quantity: number | null;
}

export interface Candidate {
  userId: string;
  /** Task types this employee may finish. */
  allowedTypes: readonly string[];
  /** > 1 is slower than the warehouse norm. */
  coefficient: number;
  /** Minutes the tasks they already have still need. */
  queuedMinutes: number;
  /** Working minutes left in the running shift. */
  capacityMinutes: number;
}

/** NO_RIGHT: nobody on shift may do the type. NO_TIME: those who may have no time left in their shift. */
export type UnassignedReason = 'NO_RIGHT' | 'NO_TIME';

export interface Distribution {
  assignments: Array<{ taskId: string; userId: string }>;
  unassigned: Array<{ taskId: string; reason: UnassignedReason }>;
}

/**
 * Tasks come most urgent first. Each goes to the employee whose shift stays the least filled with it, so
 * the load evens out and nobody gets more than fits before the shift ends. Among the people who may do the
 * type only those with the fewest rights are used: a manager gets floor work only when no worker is on shift.
 */
export function distributeTasks(
  tasks: FreeTask[],
  people: Candidate[],
  norms: Record<string, Norm>,
): Distribution {
  const load = new Map(people.map((p) => [p.userId, p.queuedMinutes]));
  const candidates = new Map<string, Candidate[]>();
  const candidatesFor = (type: string): Candidate[] => {
    let found = candidates.get(type);
    if (!found) {
      const able = people.filter((p) => p.allowedTypes.includes(type));
      const fewest = Math.min(...able.map((p) => p.allowedTypes.length));
      found = able.filter((p) => p.allowedTypes.length === fewest);
      candidates.set(type, found);
    }
    return found;
  };

  const result: Distribution = { assignments: [], unassigned: [] };
  for (const task of tasks) {
    const able = candidatesFor(task.type);
    const norm = normMinutes(norms, task.type, task.quantity);
    let best: { userId: string; minutes: number; filled: number } | null = null;
    for (const p of able) {
      const minutes = load.get(p.userId)! + norm * p.coefficient;
      const filled = minutes / p.capacityMinutes;
      if (minutes <= p.capacityMinutes && (!best || filled < best.filled))
        best = { userId: p.userId, minutes, filled };
    }
    if (best) {
      load.set(best.userId, best.minutes);
      result.assignments.push({ taskId: task.id, userId: best.userId });
    } else {
      result.unassigned.push({ taskId: task.id, reason: able.length ? 'NO_TIME' : 'NO_RIGHT' });
    }
  }
  return result;
}
