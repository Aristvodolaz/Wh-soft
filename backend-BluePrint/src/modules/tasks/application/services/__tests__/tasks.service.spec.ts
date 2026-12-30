import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { EventBusService } from '../../../../../infrastructure/event-bus/event-bus.service';
import { CommandScopeService } from '../../../../../shared/tenant/command-scope.service';
import { AppException } from '../../../../../shared/exceptions/app.exception';
import { Role } from '../../../../../shared/types/role.enum';
import { Task, TaskPriority, TaskStatus, TaskType } from '../../../domain/entities/task.entity';
import { UserRepository } from '../../../../auth/infrastructure/repositories/user.repository';
import { TaskRepository } from '../../../infrastructure/repositories/task.repository';
import { TaskActor } from '../../policies/task-access.policy';
import { TasksService } from '../tasks.service';

// ── helpers ───────────────────────────────────────────────────────────────────

const TENANT = 'tenant-uuid';
const WH_ID = 'wh-uuid';
const TASK_ID = 'task-uuid';
const USER_ID = 'user-uuid';
const manager: TaskActor = { id: USER_ID, tenantId: TENANT, role: Role.MANAGER };
const worker: TaskActor = { id: USER_ID, tenantId: TENANT, role: Role.WORKER };

const makeTask = (overrides: Partial<Task> = {}): Task =>
  Object.assign(new Task(), {
    id: TASK_ID,
    tenantId: TENANT,
    warehouseId: WH_ID,
    orderId: null,
    inventoryMovementId: null,
    type: TaskType.PICK,
    status: TaskStatus.PENDING,
    priority: TaskPriority.NORMAL,
    title: 'Pick order items',
    description: null,
    assignedTo: null,
    assignedAt: null,
    startedAt: null,
    completedAt: null,
    dueAt: null,
    fromCellId: null,
    toCellId: null,
    productId: null,
    quantity: null,
    notes: null,
    metadata: {},
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

// ── suite ─────────────────────────────────────────────────────────────────────

describe('TasksService', () => {
  let service: TasksService;
  let taskRepository: jest.Mocked<TaskRepository>;
  let eventBus: jest.Mocked<EventBusService>;
  let employee: Record<string, unknown>;
  /** Rows a conditional UPDATE changed; false: someone was faster. */
  let updated: boolean;
  const query = async (text: string): Promise<unknown[]> => {
    if (text.includes('SKIP LOCKED')) return [{ id: TASK_ID }];
    if (text.includes('SELECT status FROM tasks')) return [{ status: 'PENDING' }];
    if (text.includes('employee_warehouses')) return [employee];
    if (text.includes('UPDATE tasks')) return updated ? [{ id: TASK_ID }] : [];
    return [];
  };

  beforeEach(async () => {
    employee = { role: Role.WORKER, can_write: true, open: true, member: true, attached: true };
    updated = true;
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TasksService,
        {
          provide: TaskRepository,
          useValue: {
            findAllByTenant: jest.fn(),
            findById: jest.fn(),
            findMyTasks: jest.fn(),
            findNextPending: jest.fn(),
            findOverdue: jest.fn(),
            countActiveByUser: jest.fn(),
            save: jest.fn(),
          },
        },
        {
          provide: UserRepository,
          useValue: {
            findById: jest.fn().mockResolvedValue({ id: USER_ID, isActive: true }),
          },
        },
        {
          provide: EventBusService,
          useValue: { publish: jest.fn() },
        },
        {
          provide: CommandScopeService,
          useValue: { assertCommand: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: DataSource,
          useValue: {
            query,
            transaction: (work: (manager: { query: typeof query }) => Promise<unknown>) =>
              work({ query }),
          },
        },
      ],
    }).compile();

    service = module.get<TasksService>(TasksService);
    taskRepository = module.get(TaskRepository);
    eventBus = module.get(EventBusService);
  });

  // ── createTask ───────────────────────────────────────────────────────────────

  describe('createTask', () => {
    it('creates a PENDING task when no assignee provided', async () => {
      const task = makeTask();
      taskRepository.save.mockResolvedValueOnce(task);

      const result = await service.createTask(manager, {
        warehouseId: WH_ID,
        type: TaskType.PICK,
        title: 'Pick order items',
      });

      expect(result.status).toBe(TaskStatus.PENDING);
      expect(result.assignedTo).toBeNull();
      expect(eventBus.publish).not.toHaveBeenCalled();
    });

    it('creates an ASSIGNED task and emits event when assignee provided', async () => {
      const task = makeTask({ status: TaskStatus.ASSIGNED, assignedTo: USER_ID });
      taskRepository.save.mockResolvedValueOnce(task);

      const result = await service.createTask(manager, {
        warehouseId: WH_ID,
        type: TaskType.PICK,
        title: 'Pick order items',
        assignedTo: USER_ID,
      });

      expect(result.status).toBe(TaskStatus.ASSIGNED);
      expect(eventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({ eventName: 'task.assigned' }),
      );
    });
  });

  // ── getTask ───────────────────────────────────────────────────────────────────

  describe('getTask', () => {
    it('returns the task when found', async () => {
      taskRepository.findById.mockResolvedValueOnce(makeTask());
      const result = await service.getTask(manager, TASK_ID);
      expect(result.id).toBe(TASK_ID);
    });

    it('throws 404 when task not found', async () => {
      taskRepository.findById.mockResolvedValueOnce(null);
      await expect(service.getTask(manager, 'ghost')).rejects.toThrow(AppException);
    });
  });

  // ── assignTask ───────────────────────────────────────────────────────────────

  describe('assignTask', () => {
    it('assigns a PENDING task and emits task.assigned event', async () => {
      taskRepository.findById.mockResolvedValueOnce(makeTask());
      const assigned = makeTask({ status: TaskStatus.ASSIGNED, assignedTo: USER_ID });
      taskRepository.findById.mockResolvedValueOnce(assigned);

      const result = await service.assignTask(manager, TASK_ID, { userId: USER_ID });

      expect(result.status).toBe(TaskStatus.ASSIGNED);
      expect(result.assignedTo).toBe(USER_ID);
      expect(eventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({ eventName: 'task.assigned' }),
      );
    });

    it('refuses an employee who could not finish the task', async () => {
      taskRepository.findById.mockImplementation(async () => makeTask({ type: TaskType.COUNT }));
      const assign = () => service.assignTask(manager, TASK_ID, { userId: USER_ID });

      await expect(assign()).rejects.toThrow(/Роль сотрудника/);
      employee = { ...employee, role: Role.MANAGER, member: false };
      await expect(assign()).rejects.toThrow(/not assigned to this warehouse/);
      employee = { ...employee, member: true, open: false };
      await expect(assign()).rejects.toThrow(/not assigned to this warehouse/);
      employee = { ...employee, open: true, can_write: false };
      await expect(assign()).rejects.toThrow(/только на просмотр/);
      expect(eventBus.publish).not.toHaveBeenCalled();
    });

    it('does not take the task from a worker who has just claimed it', async () => {
      updated = false;
      taskRepository.findById.mockResolvedValueOnce(makeTask());
      await expect(service.assignTask(manager, TASK_ID, { userId: USER_ID })).rejects.toThrow(
        /already claimed/,
      );
      expect(taskRepository.save).not.toHaveBeenCalled();
    });

    it('throws 422 when task is not PENDING', async () => {
      taskRepository.findById.mockResolvedValueOnce(makeTask({ status: TaskStatus.IN_PROGRESS }));
      await expect(service.assignTask(manager, TASK_ID, { userId: USER_ID })).rejects.toThrow(
        AppException,
      );
    });
  });

  // ── autoAssign ────────────────────────────────────────────────────────────────

  describe('autoAssign', () => {
    it('assigns the next pending task to the calling user', async () => {
      taskRepository.findById.mockResolvedValueOnce(
        makeTask({ status: TaskStatus.ASSIGNED, assignedTo: USER_ID }),
      );
      const result = await service.autoAssign(worker, WH_ID);
      expect(result.assignedTo).toBe(USER_ID);
    });

    it('throws 404 when no PENDING task exists', async () => {
      const dataSource = (service as unknown as { dataSource: { transaction: jest.Mock } })
        .dataSource;
      dataSource.transaction = jest.fn(
        async (
          work: (manager: {
            query: (...args: unknown[]) => Promise<unknown[]>;
          }) => Promise<unknown>,
        ) =>
          work({
            query: async (...args: unknown[]) =>
              String(args[0]).includes('employee_warehouses') ? [employee] : [],
          }),
      );
      await expect(service.autoAssign(worker, WH_ID)).rejects.toThrow(AppException);
    });
  });

  // ── startTask ─────────────────────────────────────────────────────────────────

  describe('startTask', () => {
    it('transitions ASSIGNED → IN_PROGRESS', async () => {
      taskRepository.findById.mockResolvedValueOnce(
        makeTask({ status: TaskStatus.ASSIGNED, assignedTo: USER_ID }),
      );

      const result = await service.startTask(worker, TASK_ID);
      expect(result.status).toBe(TaskStatus.IN_PROGRESS);
      expect(result.startedAt).toBeDefined();
      expect(eventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({ eventName: 'task.started' }),
      );
    });

    it('announces a failed task', async () => {
      taskRepository.findById.mockResolvedValueOnce(makeTask({ status: TaskStatus.IN_PROGRESS }));
      await service.failTask(manager, TASK_ID);
      expect(eventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({ eventName: 'task.failed' }),
      );
    });

    it('throws 422 when task is not ASSIGNED', async () => {
      taskRepository.findById.mockResolvedValueOnce(
        makeTask({ status: TaskStatus.PENDING, assignedTo: USER_ID }),
      );
      await expect(service.startTask(worker, TASK_ID)).rejects.toThrow(AppException);
    });
  });

  // ── completeTask ──────────────────────────────────────────────────────────────

  describe('completeTask', () => {
    it('transitions IN_PROGRESS → COMPLETED and emits task.completed', async () => {
      taskRepository.findById.mockResolvedValueOnce(makeTask({ status: TaskStatus.IN_PROGRESS }));

      const result = await service.completeTask(manager, TASK_ID);

      expect(result.status).toBe(TaskStatus.COMPLETED);
      expect(result.completedAt).toBeDefined();
      expect(eventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({ eventName: 'task.completed' }),
      );
    });

    it('throws 422 when task is not IN_PROGRESS', async () => {
      taskRepository.findById.mockResolvedValueOnce(makeTask({ status: TaskStatus.ASSIGNED }));
      await expect(service.completeTask(manager, TASK_ID)).rejects.toThrow(AppException);
    });
  });

  // ── cancelTask ────────────────────────────────────────────────────────────────

  describe('cancelTask', () => {
    it('cancels a PENDING task', async () => {
      taskRepository.findById.mockResolvedValueOnce(makeTask());

      const result = await service.cancelTask(manager, TASK_ID);
      expect(result.status).toBe(TaskStatus.CANCELLED);
    });

    it('throws 422 when task is already COMPLETED', async () => {
      taskRepository.findById.mockResolvedValueOnce(makeTask({ status: TaskStatus.COMPLETED }));
      await expect(service.cancelTask(manager, TASK_ID)).rejects.toThrow(AppException);
    });
  });

  // ── getMyTasks ────────────────────────────────────────────────────────────────

  describe('getMyTasks', () => {
    it('returns assigned tasks for the user', async () => {
      taskRepository.findMyTasks.mockResolvedValueOnce([
        makeTask({ status: TaskStatus.ASSIGNED, assignedTo: USER_ID }),
      ]);

      const result = await service.getMyTasks(worker);
      expect(result.items).toHaveLength(1);
      expect(result.items[0].assignedTo).toBe(USER_ID);
    });
  });

  describe('task access', () => {
    const other = 'other-worker';

    it('does not save when a worker starts a colleague task', async () => {
      taskRepository.findById.mockResolvedValue(
        makeTask({ status: TaskStatus.ASSIGNED, assignedTo: other }),
      );
      await expect(service.startTask(worker, TASK_ID)).rejects.toThrow(AppException);
      expect(taskRepository.save).not.toHaveBeenCalled();
      expect(eventBus.publish).not.toHaveBeenCalled();
    });

    it('does not save when the task belongs to another tenant', async () => {
      taskRepository.findById.mockResolvedValue(
        makeTask({ tenantId: 'foreign-tenant', status: TaskStatus.ASSIGNED, assignedTo: USER_ID }),
      );
      await expect(service.completeTask(worker, TASK_ID)).rejects.toThrow(AppException);
      expect(taskRepository.save).not.toHaveBeenCalled();
    });

    it('does not query when the actor tenant is unknown', async () => {
      const unknown = { id: USER_ID, tenantId: '', role: Role.WORKER };
      await expect(service.failTask(unknown, TASK_ID)).rejects.toThrow(AppException);
      expect(taskRepository.findById).not.toHaveBeenCalled();
      expect(taskRepository.save).not.toHaveBeenCalled();
    });

    it('lets a manager complete a task assigned to someone else', async () => {
      taskRepository.findById.mockResolvedValue(
        makeTask({ status: TaskStatus.IN_PROGRESS, assignedTo: other }),
      );
      const result = await service.completeTask(manager, TASK_ID);
      expect(result.status).toBe(TaskStatus.COMPLETED);
      expect(result.assignedTo).toBe(other);
    });

    it('does not overwrite a status that changed after the read', async () => {
      updated = false;
      taskRepository.findById.mockResolvedValue(makeTask({ status: TaskStatus.IN_PROGRESS }));
      await expect(service.completeTask(manager, TASK_ID)).rejects.toThrow(/changed since/);
      await expect(service.failTask(manager, TASK_ID)).rejects.toThrow(/changed since/);
      taskRepository.findById.mockResolvedValue(makeTask({ status: TaskStatus.ASSIGNED }));
      await expect(service.startTask(manager, TASK_ID)).rejects.toThrow(/changed since/);
      expect(taskRepository.save).not.toHaveBeenCalled();
      expect(eventBus.publish).not.toHaveBeenCalled();
    });

    it('does not save when command scope rejects a foreign reference', async () => {
      const scope = (service as unknown as { scope: { assertCommand: jest.Mock } }).scope;
      scope.assertCommand.mockRejectedValueOnce(
        AppException.unprocessable('Warehouse does not belong to this tenant'),
      );
      await expect(
        service.createTask(manager, { warehouseId: 'wh-b', type: TaskType.PICK, title: 'Pick' }),
      ).rejects.toThrow(/belong/);
      expect(taskRepository.save).not.toHaveBeenCalled();
      expect(eventBus.publish).not.toHaveBeenCalled();
    });
  });
});
