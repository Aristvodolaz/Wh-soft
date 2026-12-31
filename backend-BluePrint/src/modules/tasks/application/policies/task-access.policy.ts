import { AppException } from '../../../../shared/exceptions/app.exception';
import { Role } from '../../../../shared/types/role.enum';
import {
  hasStockPermission,
  StockPermission,
  stockPermissionForMovement,
} from '../../../../shared/authz/stock-permissions';
import { TaskStatus, TaskType } from '../../domain/entities/task.entity';

/**
 * One task-access policy for REST, sync, and later event handlers.
 *
 * Read every task in the tenant: SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER, ANALYST.
 * Overdue list: the same roles except ANALYST.
 * A WORKER reads only their assignment, or a PENDING task with no assignee that their role may finish.
 * Claim and auto-assign (self only): those managers plus WORKER, and only a free task.
 * Start, complete, fail: WORKER only when assignedTo is themselves.
 * Managers may do those three for any assignee in the same tenant.
 * Create, assign to someone else, and cancel: managers only. ANALYST is read-only.
 * Unknown roles and a task whose tenant is not the actor's tenant are denied.
 */
export type TaskAction =
  | 'list'
  | 'readOverdue'
  | 'readOwn'
  | 'read'
  | 'create'
  | 'assign'
  | 'autoAssign'
  | 'claim'
  | 'start'
  | 'complete'
  | 'fail'
  | 'cancel';

/**
 * The right that finishing a task of each type needs. Nobody is given, offered or lets themselves take a task
 * without it. PICK, PACK, INSPECT and LOAD change no stock: they are floor work, like a transfer.
 */
export const TASK_PERMISSION: Record<TaskType, StockPermission> = {
  [TaskType.RECEIVE]: stockPermissionForMovement('INBOUND'),
  [TaskType.PUT_AWAY]: 'stock.transfer',
  [TaskType.TRANSFER]: 'stock.transfer',
  [TaskType.REPLENISH]: 'stock.transfer',
  [TaskType.PICK]: 'stock.transfer',
  [TaskType.PACK]: 'stock.transfer',
  [TaskType.INSPECT]: 'stock.transfer',
  [TaskType.LOAD]: 'stock.transfer',
  [TaskType.COUNT]: 'stock.adjust',
  // The same right as POST /orders/:id/ship.
  [TaskType.SHIP]: stockPermissionForMovement('OUTBOUND'),
};

export function canPerformTask(role: string | null | undefined, type: TaskType): boolean {
  return hasStockPermission(role, TASK_PERMISSION[type]);
}

export interface TaskActor {
  id: string;
  tenantId: string;
  role: string;
  /** Warehouses the user may read; null means no warehouse restriction. */
  readWarehouseIds?: string[] | null;
}

/** True when the actor has no warehouse restriction or the warehouse is in their allowlist. */
export function isWarehouseAllowed(actor: TaskActor, warehouseId: string): boolean {
  return !Array.isArray(actor.readWarehouseIds) || actor.readWarehouseIds.includes(warehouseId);
}

export interface TaskSubject {
  tenantId: string;
  warehouseId?: string;
  assignedTo?: string | null;
  status?: string;
  type?: TaskType;
}

const MANAGERS = new Set<string>([Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER]);
const READERS = new Set<string>([
  Role.SUPER_ADMIN,
  Role.WAREHOUSE_ADMIN,
  Role.MANAGER,
  Role.ANALYST,
]);
const KNOWN = new Set<string>([...READERS, Role.WORKER]);

const ON_BEHALF = new Set<TaskAction>(['start', 'complete', 'fail']);

/** System jobs that create tasks for a tenant, not a logged-in worker. */
export function systemActor(tenantId: string): TaskActor {
  return { id: 'system', tenantId, role: Role.SUPER_ADMIN };
}

export function decideTaskAccess(
  actor: TaskActor,
  action: TaskAction,
  subject?: TaskSubject,
): 'allow' | 'deny' {
  if (!actor.id || !actor.tenantId || !KNOWN.has(actor.role)) return 'deny';
  if (subject && subject.tenantId !== actor.tenantId) return 'deny';
  if (subject?.warehouseId && !isWarehouseAllowed(actor, subject.warehouseId)) return 'deny';

  if (action === 'list' || action === 'readOverdue') {
    if (action === 'readOverdue' && actor.role === Role.ANALYST) return 'deny';
    return READERS.has(actor.role) ? 'allow' : 'deny';
  }
  if (action === 'readOwn') return 'allow';
  if (action === 'create' || action === 'assign' || action === 'cancel') {
    return MANAGERS.has(actor.role) ? 'allow' : 'deny';
  }
  if (action === 'autoAssign') {
    return actor.role === Role.WORKER || MANAGERS.has(actor.role) ? 'allow' : 'deny';
  }
  if (action === 'claim') {
    if (actor.role !== Role.WORKER && !MANAGERS.has(actor.role)) return 'deny';
    if (!subject) return 'deny';
    if (subject.assignedTo && subject.assignedTo !== actor.id) return 'deny';
    return 'allow';
  }
  if (action === 'read') {
    if (!subject) return 'deny';
    if (READERS.has(actor.role)) return 'allow';
    if (actor.role !== Role.WORKER) return 'deny';
    if (subject.assignedTo === actor.id) return 'allow';
    if (subject.assignedTo || subject.status !== TaskStatus.PENDING) return 'deny';
    return !subject.type || canPerformTask(actor.role, subject.type) ? 'allow' : 'deny';
  }
  if (ON_BEHALF.has(action)) {
    if (!subject) return 'deny';
    if (MANAGERS.has(actor.role)) return 'allow';
    if (actor.role === Role.WORKER && subject.assignedTo === actor.id) return 'allow';
    return 'deny';
  }
  return 'deny';
}

export function assertTaskAccess(
  actor: TaskActor,
  action: TaskAction,
  subject?: TaskSubject,
): void {
  if (decideTaskAccess(actor, action, subject) === 'deny') {
    throw AppException.forbidden('Not allowed to perform this task action');
  }
}
