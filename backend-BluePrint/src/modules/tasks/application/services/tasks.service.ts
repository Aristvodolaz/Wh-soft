import { Injectable, Logger } from '@nestjs/common';
import { EventBusService } from '../../../../infrastructure/event-bus/event-bus.service';
import { AppException } from '../../../../shared/exceptions/app.exception';
import {
  Task,
  TaskPriority,
  TaskStatus,
  TaskType,
  TASK_TERMINAL_STATUSES,
} from '../../domain/entities/task.entity';
import { TaskFilters, TaskRepository } from '../../infrastructure/repositories/task.repository';
import { UserRepository } from '../../../auth/infrastructure/repositories/user.repository';
import { AssignTaskDto } from '../dto/assign-task.dto';
import { CompleteTaskDto } from '../dto/complete-task.dto';
import { CreateTaskDto } from '../dto/create-task.dto';
import { TaskResponseDto } from '../dto/task-response.dto';
import { assertTaskAccess, isWarehouseAllowed, systemActor, TaskActor } from '../policies/task-access.policy';
import { SCAN_POSTED_TYPES } from './task-posting';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import {
  includesTerm,
  ListQuery,
  sliceList,
} from '../../../inventory/application/services/movement-page';
import { Sql } from '../../../inventory/application/services/stock-move';
import { DataSource } from 'typeorm';
import {
  autoAssignTask,
  cancelTask as cancelTaskSql,
  claimTask as claimTaskSql,
  completeTask as completeTaskSql,
} from './task-lifecycle';

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(
    private readonly taskRepository: TaskRepository,
    private readonly userRepository: UserRepository,
    private readonly eventBus: EventBusService,
    private readonly scope: CommandScopeService,
    private readonly dataSource: DataSource,
  ) {}

  // ── Queries ──────────────────────────────────────────────────────────────────

  async listTasks(
    actor: TaskActor,
    filters: TaskFilters = {},
  ): Promise<{ items: TaskResponseDto[]; nextCursor: string | null }> {
    assertTaskAccess(actor, 'list', { tenantId: actor.tenantId });
    const tasks = await this.taskRepository.findAllByTenant(actor.tenantId, filters);
    return this.pageTasks(
      tasks.filter((task) => isWarehouseAllowed(actor, task.warehouseId)).map((task) => this.toResponse(task)),
      filters,
    );
  }

  async getTask(actor: TaskActor, taskId: string): Promise<TaskResponseDto> {
    assertTaskAccess(actor, 'readOwn', { tenantId: actor.tenantId });
    const task = await this.requireTask(actor.tenantId, taskId);
    assertTaskAccess(actor, 'read', task);
    return this.toResponse(task);
  }

  /**
   * Worker inbox — active tasks (ASSIGNED or IN_PROGRESS) for the calling user,
   * ordered by priority then due date.
   */
  async getMyTasks(
    actor: TaskActor,
    query: ListQuery = {},
  ): Promise<{ items: TaskResponseDto[]; nextCursor: string | null }> {
    assertTaskAccess(actor, 'readOwn', { tenantId: actor.tenantId });
    const tasks = await this.taskRepository.findMyTasks(actor.id, actor.tenantId);
    return this.pageTasks(
      tasks.filter((task) => isWarehouseAllowed(actor, task.warehouseId)).map((task) => this.toResponse(task)),
      query,
    );
  }

  async getOverdueTasks(
    actor: TaskActor,
    warehouseId?: string,
    query: ListQuery = {},
  ): Promise<{ items: TaskResponseDto[]; nextCursor: string | null }> {
    assertTaskAccess(actor, 'readOverdue', { tenantId: actor.tenantId });
    const tasks = await this.taskRepository.findOverdue(actor.tenantId, warehouseId);
    return this.pageTasks(
      tasks.filter((task) => isWarehouseAllowed(actor, task.warehouseId)).map((task) => this.toResponse(task)),
      query,
    );
  }

  // ── Commands ─────────────────────────────────────────────────────────────────

  async createTask(
    actorOrTenant: TaskActor | string,
    dto: CreateTaskDto,
  ): Promise<TaskResponseDto> {
    const actor = typeof actorOrTenant === 'string' ? systemActor(actorOrTenant) : actorOrTenant;
    assertTaskAccess(actor, 'create', { tenantId: actor.tenantId });
    await this.scope.assertCommand({
      tenantId: actor.tenantId,
      warehouseId: dto.warehouseId,
      cellIds: [dto.fromCellId, dto.toCellId],
      productIds: dto.productId ? [dto.productId] : [],
      orderId: dto.orderId,
      assigneeId: dto.assignedTo,
    });
    const now = new Date();
    const tenantId = actor.tenantId;

    const task = Object.assign(new Task(), {
      tenantId,
      warehouseId: dto.warehouseId,
      type: dto.type,
      status: dto.assignedTo ? TaskStatus.ASSIGNED : TaskStatus.PENDING,
      priority: dto.priority ?? TaskPriority.NORMAL,
      title: dto.title,
      description: dto.description ?? null,
      assignedTo: dto.assignedTo ?? null,
      assignedAt: dto.assignedTo ? now : null,
      startedAt: null,
      completedAt: null,
      dueAt: dto.dueAt ? new Date(dto.dueAt) : null,
      orderId: dto.orderId ?? null,
      inventoryMovementId: dto.inventoryMovementId ?? null,
      fromCellId: dto.fromCellId ?? null,
      toCellId: dto.toCellId ?? null,
      productId: dto.productId ?? null,
      quantity: dto.quantity ?? null,
      notes: dto.notes ?? null,
      metadata: dto.metadata ?? {},
    });

    const saved = await this.taskRepository.save(task);
    this.logger.log(`Task "${saved.title}" (${saved.type}) created for tenant ${tenantId}`);

    if (saved.assignedTo) {
      void this.eventBus.publish({
        eventName: 'task.assigned',
        occurredAt: now,
        aggregateId: saved.id,
        tenantId,
        payload: { taskId: saved.id, assignedTo: saved.assignedTo, type: saved.type },
      });
    }

    return this.toResponse(saved);
  }

  /**
   * Assign a PENDING task to a specific worker.
   * Managers / dispatchers call this endpoint.
   */
  async assignTask(actor: TaskActor, taskId: string, dto: AssignTaskDto): Promise<TaskResponseDto> {
    assertTaskAccess(actor, 'readOwn', { tenantId: actor.tenantId });
    const task = await this.requireTask(actor.tenantId, taskId);
    assertTaskAccess(actor, 'assign', task);
    await this.scope.assertCommand({
      tenantId: actor.tenantId,
      warehouseId: task.warehouseId,
      assigneeId: dto.userId,
    });
    const tenantId = actor.tenantId;

    if (task.status !== TaskStatus.PENDING) {
      throw AppException.unprocessable(
        `Task can only be assigned from PENDING status (current: ${task.status})`,
      );
    }

    const user = await this.userRepository.findById(dto.userId, tenantId);
    if (!user) {
      throw AppException.notFound(
        'User',
        dto.userId,
        'Пользователь с таким ID не найден в системе. Назначайте только на зарегистрированных пользователей.',
      );
    }

    if (!user.isActive) {
      throw AppException.unprocessable(`Cannot assign task to inactive user ${dto.userId}`);
    }
    const member = await this.dataSource.query(
      `SELECT 1 AS ok FROM employee_warehouses WHERE tenant_id = $1 AND user_id = $2 AND warehouse_id = $3`,
      [tenantId, dto.userId, task.warehouseId],
    );
    if (!Array.isArray(member) || member.length === 0) {
      throw AppException.unprocessable('Employee is not assigned to this warehouse');
    }

    const now = new Date();
    task.assignedTo = dto.userId;
    task.assignedAt = now;
    task.status = TaskStatus.ASSIGNED;

    const saved = await this.taskRepository.save(task);
    this.logger.log(`Task ${taskId} assigned to ${dto.userId}`);

    void this.eventBus.publish({
      eventName: 'task.assigned',
      occurredAt: now,
      aggregateId: saved.id,
      tenantId,
      payload: { taskId: saved.id, assignedTo: dto.userId, type: saved.type },
    });

    return this.toResponse(saved);
  }

  /**
   * Auto-assign: find the highest-priority PENDING task in the warehouse
   * and assign it to the requesting user (self-serve model for workers).
   */
  async autoAssign(
    actor: TaskActor,
    warehouseId: string,
    type?: TaskType,
  ): Promise<TaskResponseDto> {
    assertTaskAccess(actor, 'autoAssign', { tenantId: actor.tenantId });
    const tenantId = actor.tenantId;
    const userId = actor.id;
    const user = await this.userRepository.findById(userId, tenantId);
    if (!user) {
      throw AppException.notFound('User', userId, 'Текущий пользователь не найден в системе.');
    }

    if (!user.isActive) {
      throw AppException.unprocessable(`Cannot auto-assign task to inactive user ${userId}`);
    }

    const claimed = await this.dataSource.transaction((manager) =>
      autoAssignTask(sqlOf(manager), { tenantId, warehouseId, userId, type: type ?? null }),
    );
    const saved = await this.requireTask(tenantId, claimed.id);
    this.logger.log(`Task ${saved.id} auto-assigned to ${userId}`);

    void this.eventBus.publish({
      eventName: 'task.assigned',
      occurredAt: new Date(),
      aggregateId: saved.id,
      tenantId,
      payload: { taskId: saved.id, assignedTo: userId, type: saved.type },
    });

    return this.toResponse(saved);
  }

  /**
   * Claim a specific task by UUID — worker can self-assign a PENDING task.
   */
  async claimTask(actor: TaskActor, taskId: string): Promise<TaskResponseDto> {
    assertTaskAccess(actor, 'readOwn', { tenantId: actor.tenantId });
    const task = await this.requireTask(actor.tenantId, taskId);
    assertTaskAccess(actor, 'claim', task);
    const tenantId = actor.tenantId;
    const userId = actor.id;

    if (task.status !== TaskStatus.PENDING) {
      throw AppException.unprocessable(
        `Task can only be claimed from PENDING status (current: ${task.status})`,
      );
    }

    const user = await this.userRepository.findById(userId, tenantId);
    if (!user) {
      throw AppException.notFound('User', userId, 'Текущий пользователь не найден в системе.');
    }

    if (!user.isActive) {
      throw AppException.unprocessable(`Cannot claim task with inactive user account ${userId}`);
    }

    await this.dataSource.transaction((manager) =>
      claimTaskSql(sqlOf(manager), { tenantId, taskId, userId }),
    );
    const saved = await this.requireTask(tenantId, taskId);
    this.logger.log(`Task ${taskId} claimed by ${userId}`);

    void this.eventBus.publish({
      eventName: 'task.assigned',
      occurredAt: new Date(),
      aggregateId: saved.id,
      tenantId,
      payload: { taskId: saved.id, assignedTo: userId, type: saved.type },
    });

    return this.toResponse(saved);
  }

  /**
   * Start a task — ASSIGNED → IN_PROGRESS.
   * The worker must be the assignee (or a manager can start on their behalf).
   */
  async startTask(
    actor: TaskActor,
    taskId: string,
    manager?: { query: (text: string, params?: unknown[]) => Promise<unknown> },
  ): Promise<TaskResponseDto> {
    assertTaskAccess(actor, 'readOwn', { tenantId: actor.tenantId });
    const task = await this.requireTask(actor.tenantId, taskId);
    assertTaskAccess(actor, 'start', task);

    if (task.status !== TaskStatus.ASSIGNED) {
      throw AppException.unprocessable(
        `Task must be ASSIGNED before it can be started (current: ${task.status})`,
      );
    }

    const now = new Date();
    if (manager) {
      const updated = await manager.query(
        `UPDATE tasks SET status = 'IN_PROGRESS', started_at = $3
         WHERE id = $1 AND tenant_id = $2 AND status = 'ASSIGNED'
         RETURNING id`,
        [taskId, actor.tenantId, now],
      );
      if (!Array.isArray(updated) || updated.length === 0) {
        throw AppException.unprocessable(
          `Task must be ASSIGNED before it can be started (current: ${task.status})`,
        );
      }
      return { ...this.toResponse(task), status: TaskStatus.IN_PROGRESS, startedAt: now };
    }
    task.status = TaskStatus.IN_PROGRESS;
    task.startedAt = now;

    return this.toResponse(await this.taskRepository.save(task));
  }

  /**
   * Complete a task — IN_PROGRESS → COMPLETED.
   * Emits task.completed domain event.
   */
  async completeTask(
    actor: TaskActor,
    taskId: string,
    dto: CompleteTaskDto = {},
    manager?: { query: (text: string, params?: unknown[]) => Promise<unknown> },
  ): Promise<TaskResponseDto> {
    assertTaskAccess(actor, 'readOwn', { tenantId: actor.tenantId });
    const task = await this.requireTask(actor.tenantId, taskId);
    assertTaskAccess(actor, 'complete', task);
    const userId = actor.id;
    const tenantId = actor.tenantId;

    if (task.status !== TaskStatus.IN_PROGRESS) {
      throw AppException.unprocessable(
        `Task must be IN_PROGRESS to complete (current: ${task.status})`,
      );
    }

    const postsStock =
      task.type === TaskType.TRANSFER ||
      task.type === TaskType.REPLENISH ||
      (task.type === TaskType.PICK && !!task.orderId && !!task.fromCellId) ||
      (SCAN_POSTED_TYPES as readonly string[]).includes(task.type);
    if (postsStock) {
      const posted = {
        commandId: taskId,
        tenantId,
        taskId,
        performedBy: userId,
        scan: {
          productId: dto.productId,
          inventoryItemId: dto.inventoryItemId,
          cellId: dto.cellId,
          quantity: dto.quantity,
          expectedQuantity: dto.expectedQuantity,
        },
      };
      if (manager) {
        await completeTaskSql(sqlOf(manager), posted);
        return { ...this.toResponse(task), status: TaskStatus.COMPLETED, completedAt: new Date() };
      }
      await this.dataSource.transaction((tx) => completeTaskSql(sqlOf(tx), posted));
      const saved = await this.requireTask(tenantId, taskId);
      void this.eventBus.publish({
        eventName: 'task.completed',
        occurredAt: new Date(),
        aggregateId: saved.id,
        tenantId,
        payload: {
          tenantId,
          taskId: saved.id,
          type: saved.type,
          performedBy: userId,
          orderId: saved.orderId,
          inventoryMovementId: saved.inventoryMovementId,
        },
      });
      return this.toResponse(saved);
    }

    const now = new Date();
    if (manager) {
      const updated = await manager.query(
        `UPDATE tasks SET status = 'COMPLETED', completed_at = $3, notes = COALESCE($4, notes)
         WHERE id = $1 AND tenant_id = $2 AND status = 'IN_PROGRESS'
         RETURNING id`,
        [taskId, tenantId, now, dto.notes ?? null],
      );
      if (!Array.isArray(updated) || updated.length === 0) {
        throw AppException.unprocessable(
          `Task must be IN_PROGRESS to complete (current: ${task.status})`,
        );
      }
      return {
        ...this.toResponse(task),
        status: TaskStatus.COMPLETED,
        completedAt: now,
        notes: dto.notes ?? task.notes,
      };
    }
    task.status = TaskStatus.COMPLETED;
    task.completedAt = now;
    if (dto.notes) task.notes = dto.notes;

    const saved = await this.taskRepository.save(task);
    this.logger.log(`Task ${taskId} completed by ${userId}`);

    void this.eventBus.publish({
      eventName: 'task.completed',
      occurredAt: now,
      aggregateId: saved.id,
      tenantId,
      payload: {
        tenantId,
        taskId: saved.id,
        type: saved.type,
        performedBy: userId,
        orderId: saved.orderId,
        inventoryMovementId: saved.inventoryMovementId,
      },
    });

    return this.toResponse(saved);
  }

  /**
   * Fail a task — IN_PROGRESS → FAILED.
   * Records failure notes for supervisor review.
   */
  async failTask(
    actor: TaskActor,
    taskId: string,
    dto: CompleteTaskDto = {},
  ): Promise<TaskResponseDto> {
    assertTaskAccess(actor, 'readOwn', { tenantId: actor.tenantId });
    const task = await this.requireTask(actor.tenantId, taskId);
    assertTaskAccess(actor, 'fail', task);
    const userId = actor.id;

    if (task.status !== TaskStatus.IN_PROGRESS) {
      throw AppException.unprocessable(
        `Task must be IN_PROGRESS to mark as failed (current: ${task.status})`,
      );
    }

    task.status = TaskStatus.FAILED;
    if (dto.notes) task.notes = dto.notes;

    const saved = await this.taskRepository.save(task);
    this.logger.warn(`Task ${taskId} marked as FAILED by ${userId}`);
    return this.toResponse(saved);
  }

  /** Cancel any non-terminal task */
  async cancelTask(actor: TaskActor, taskId: string): Promise<TaskResponseDto> {
    assertTaskAccess(actor, 'readOwn', { tenantId: actor.tenantId });
    const task = await this.requireTask(actor.tenantId, taskId);
    assertTaskAccess(actor, 'cancel', task);

    if (task.status === TaskStatus.COMPLETED) {
      throw AppException.unprocessable(
        'A posted task cannot be cancelled without a compensating command',
      );
    }
    if (TASK_TERMINAL_STATUSES.has(task.status)) {
      throw AppException.unprocessable(
        `Task is in terminal status "${task.status}" and cannot be cancelled`,
      );
    }

    task.status = TaskStatus.CANCELLED;
    return this.toResponse(await this.taskRepository.save(task));
  }

  // ── Helpers ───────────────────────────────────────────────────────────────────

  private async requireTask(tenantId: string, taskId: string): Promise<Task> {
    const task = await this.taskRepository.findById(taskId, tenantId);
    if (!task) throw AppException.notFound('Task', taskId);
    return task;
  }

  private pageTasks(tasks: TaskResponseDto[], query: ListQuery) {
    try {
      return sliceList(tasks, query, (task) => includesTerm(query.search, [task.title, task.type]));
    } catch {
      throw AppException.unprocessable('Invalid list cursor');
    }
  }

  private toResponse(task: Task): TaskResponseDto {
    return {
      id: task.id,
      tenantId: task.tenantId,
      warehouseId: task.warehouseId,
      orderId: task.orderId,
      inventoryMovementId: task.inventoryMovementId,
      type: task.type,
      status: task.status,
      priority: task.priority,
      title: task.title,
      description: task.description,
      assignedTo: task.assignedTo,
      assignedAt: task.assignedAt,
      startedAt: task.startedAt,
      completedAt: task.completedAt,
      dueAt: task.dueAt,
      fromCellId: task.fromCellId,
      toCellId: task.toCellId,
      productId: task.productId,
      quantity: task.quantity,
      notes: task.notes,
      metadata: task.metadata,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
    };
  }
}

function sqlOf(manager: { query: (text: string, params?: unknown[]) => Promise<unknown> }): Sql {
  return {
    async query(text, params) {
      const result = await manager.query(text, params);
      return Array.isArray(result) ? result : [];
    },
  };
}
