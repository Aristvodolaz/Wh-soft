import { Role } from '../../../../shared/types/role.enum';
import { TaskStatus, TaskType } from '../../domain/entities/task.entity';
import { canPerformTask, decideTaskAccess, TaskAction, TaskActor } from './task-access.policy';

const TENANT = 'tenant-a';
const actor = (role: string, id = 'user-a', tenantId = TENANT): TaskActor => ({
  id,
  tenantId,
  role,
});
const own = { tenantId: TENANT, assignedTo: 'user-a', status: TaskStatus.ASSIGNED };
const other = { tenantId: TENANT, assignedTo: 'user-b', status: TaskStatus.ASSIGNED };
const free = { tenantId: TENANT, assignedTo: null, status: TaskStatus.PENDING };
const foreign = { tenantId: 'tenant-b', assignedTo: 'user-a', status: TaskStatus.ASSIGNED };

describe('task access policy', () => {
  const roles = [Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER, Role.ANALYST];

  it.each(roles.filter((role) => role !== Role.WORKER))(
    '%s may read another worker task',
    (role) => {
      expect(decideTaskAccess(actor(role), 'read', other)).toBe('allow');
    },
  );

  it('a worker may read and finish only their own assignment', () => {
    expect(decideTaskAccess(actor(Role.WORKER), 'read', own)).toBe('allow');
    expect(decideTaskAccess(actor(Role.WORKER), 'start', own)).toBe('allow');
    expect(decideTaskAccess(actor(Role.WORKER), 'complete', own)).toBe('allow');
    expect(decideTaskAccess(actor(Role.WORKER), 'fail', own)).toBe('allow');
    expect(decideTaskAccess(actor(Role.WORKER), 'read', other)).toBe('deny');
    expect(decideTaskAccess(actor(Role.WORKER), 'start', other)).toBe('deny');
    expect(decideTaskAccess(actor(Role.WORKER), 'complete', other)).toBe('deny');
    expect(decideTaskAccess(actor(Role.WORKER), 'fail', other)).toBe('deny');
  });

  it('a worker may claim a free task and not a colleague task', () => {
    expect(decideTaskAccess(actor(Role.WORKER), 'claim', free)).toBe('allow');
    expect(decideTaskAccess(actor(Role.WORKER), 'read', free)).toBe('allow');
    expect(decideTaskAccess(actor(Role.WORKER), 'claim', other)).toBe('deny');
    expect(decideTaskAccess(actor(Role.ANALYST), 'claim', free)).toBe('deny');
  });

  it.each([Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER] as const)(
    '%s may act for an assignee',
    (role) => {
      expect(decideTaskAccess(actor(role), 'start', other)).toBe('allow');
      expect(decideTaskAccess(actor(role), 'complete', other)).toBe('allow');
      expect(decideTaskAccess(actor(role), 'fail', other)).toBe('allow');
      expect(decideTaskAccess(actor(Role.ANALYST), 'start', other)).toBe('deny');
      expect(decideTaskAccess(actor(Role.WORKER), 'list', { tenantId: TENANT })).toBe('deny');
    },
  );

  it('denies an unknown role and a foreign or empty tenant', () => {
    const actions: TaskAction[] = ['read', 'start', 'complete', 'fail', 'claim', 'list'];
    for (const action of actions) {
      expect(decideTaskAccess(actor('INTERN'), action, own)).toBe('deny');
      expect(decideTaskAccess(actor(Role.MANAGER, 'user-a', ''), action, own)).toBe('deny');
      expect(decideTaskAccess(actor(Role.SUPER_ADMIN), action, foreign)).toBe('deny');
      expect(decideTaskAccess(actor(Role.WORKER), action, foreign)).toBe('deny');
    }
  });
});

describe('which role may do which task', () => {
  const FLOOR = [
    TaskType.RECEIVE,
    TaskType.PUT_AWAY,
    TaskType.PICK,
    TaskType.PACK,
    TaskType.LOAD,
    TaskType.TRANSFER,
    TaskType.REPLENISH,
    TaskType.INSPECT,
  ];
  const ALL = Object.values(TaskType);
  const allowed: Record<string, TaskType[]> = {
    [Role.SUPER_ADMIN]: ALL,
    [Role.WAREHOUSE_ADMIN]: ALL,
    [Role.MANAGER]: ALL,
    // A count changes the stock and a shipment writes it off: both need a manager.
    [Role.WORKER]: FLOOR,
    [Role.ANALYST]: [],
    INTERN: [],
  };

  it.each(Object.keys(allowed))('%s', (role) => {
    expect(ALL.filter((type) => canPerformTask(role, type)).sort()).toEqual(
      [...allowed[role]].sort(),
    );
  });

  it('a worker does not see a free task they could not finish', () => {
    for (const type of ALL) {
      const expected = FLOOR.includes(type) ? 'allow' : 'deny';
      expect(decideTaskAccess(actor(Role.WORKER), 'read', { ...free, type })).toBe(expected);
    }
  });
});

describe('warehouse allowlist on task actions', () => {
  const WH_A = '11111111-1111-4111-8111-111111111111';
  const WH_B = '22222222-2222-4222-8222-222222222222';
  const worker = (readWarehouseIds: string[] | null): TaskActor => ({
    id: 'w1',
    tenantId: 't1',
    role: Role.WORKER,
    readWarehouseIds,
  });
  const task = {
    tenantId: 't1',
    warehouseId: WH_B,
    assignedTo: 'w1',
    status: TaskStatus.IN_PROGRESS,
  };

  it('denies a task in a warehouse outside the allowlist, even when assigned to the worker', () => {
    expect(decideTaskAccess(worker([WH_A]), 'complete', task)).toBe('deny');
    expect(decideTaskAccess(worker([WH_A]), 'read', task)).toBe('deny');
  });

  it('allows a task in an allowed warehouse, and no restriction when the list is null', () => {
    expect(decideTaskAccess(worker([WH_B]), 'complete', task)).toBe('allow');
    expect(decideTaskAccess(worker(null), 'complete', task)).toBe('allow');
  });
});
