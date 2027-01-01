import { Injectable, Logger } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource, EntityManager } from 'typeorm';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { rowsOf } from '../../../../shared/database/rows-of';
import { JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import {
  assertTaskAccess,
  TaskActor,
  isWarehouseAllowed,
} from '../../../tasks/application/policies/task-access.policy';
import { MoveInventoryDto } from '../../../inventory/application/dto/move-inventory.dto';
import { InventoryService } from '../../../inventory/application/services/inventory.service';
import { CompleteTaskDto } from '../../../tasks/application/dto/complete-task.dto';
import { TasksService } from '../../../tasks/application/services/tasks.service';
import {
  OperationResultDto,
  PullQueryDto,
  PushDto,
  PushResponseDto,
  SyncOperationDto,
  SyncOperationType,
} from '../dto/sync.dto';
import { claimAndApply, hashBody } from './sync-ledger';
import { loadTaskData } from './task-data';

/** Client clocks drift; accept `occurredAt` only inside this window. */
const MAX_BACKDATE_MS = 7 * 24 * 3_600_000;
const MAX_FUTURE_SKEW_MS = 5 * 60_000;
/** updated_at is the start of a transaction: one that committed after the previous pull can be older than its cursor. */
const PULL_OVERLAP_MS = 60_000;

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly inventory: InventoryService,
    private readonly tasks: TasksService,
  ) {}

  // ── Push ──────────────────────────────────────────────────────────────────────

  /**
   * Idempotent batch apply. The ledger row, the effect, and the stored result commit together.
   * A repeated op_id returns the stored outcome and does not run the effect again.
   */
  async push(user: JwtPayload, dto: PushDto): Promise<PushResponseDto> {
    const results: OperationResultDto[] = [];
    let halted = false;
    for (const op of dto.operations) {
      if (halted) {
        // Order matters (START → COMPLETE): after a transient failure nothing later may run,
        // otherwise a dependent op would be refused for the wrong reason and lost.
        results.push({
          opId: op.opId,
          outcome: 'RETRY',
          error: { code: 'SKIPPED_ORDER', message: 'An earlier operation must be retried first' },
        });
        continue;
      }
      const r = await this.processOne(user, dto.deviceId, op);
      results.push(r);
      if (r.outcome === 'RETRY' || r.outcome === 'IN_FLIGHT') halted = true;
    }
    return { serverTime: new Date().toISOString(), results };
  }

  private async processOne(
    user: JwtPayload,
    deviceId: string,
    op: SyncOperationDto,
  ): Promise<OperationResultDto> {
    const hash = hashBody({ type: op.type, occurredAt: op.occurredAt, payload: op.payload });
    try {
      return await this.dataSource.transaction(async (manager) =>
        claimAndApply(
          {
            query: async (text, params) => rowsOf(await manager.query(text, params)),
          },
          {
            tenantId: user.tenantId,
            opId: op.opId,
            deviceId,
            userId: user.sub,
            type: op.type,
            occurredAt: op.occurredAt,
            hash,
          },
          () => this.execute(user, op, manager),
        ),
      );
    } catch (err) {
      this.logger.error(`sync op ${op.opId} (${op.type}) failed: ${(err as Error).message}`);
      return {
        opId: op.opId,
        outcome: 'RETRY',
        error: { code: 'TRANSIENT', message: 'Temporary server error' },
      };
    }
  }

  // ── Operations ────────────────────────────────────────────────────────────────

  private async execute(
    user: JwtPayload,
    op: SyncOperationDto,
    manager: EntityManager,
  ): Promise<unknown> {
    switch (op.type) {
      case SyncOperationType.INVENTORY_MOVE: {
        const dto = await this.parse(MoveInventoryDto, op.payload);
        assertWarehouseScope(actorOf(user), dto.warehouseId);
        return this.inventory.move(user.tenantId, user.sub, dto, manager);
      }
      case SyncOperationType.TASK_START: {
        const taskId = await this.ownTask(user, op.payload, 'start', manager);
        const res = await this.tasks.startTask(actorOf(user), taskId, manager);
        await this.backdate(manager, user.tenantId, taskId, 'started_at', op.occurredAt);
        return res;
      }
      case SyncOperationType.TASK_COMPLETE: {
        const taskId = await this.ownTask(user, op.payload, 'complete', manager);
        const dto = await this.parse(CompleteTaskDto, op.payload);
        const res = await this.tasks.completeTask(actorOf(user), taskId, dto, manager);
        await this.backdate(manager, user.tenantId, taskId, 'completed_at', op.occurredAt);
        return res;
      }
      case SyncOperationType.TASK_FAIL: {
        const taskId = await this.ownTask(user, op.payload, 'fail', manager);
        const dto = await this.parse(CompleteTaskDto, op.payload);
        return this.tasks.failTask(actorOf(user), taskId, dto, manager);
      }
      default:
        throw AppException.unprocessable(`Unsupported operation type "${String(op.type)}"`);
    }
  }

  private async parse<T extends object>(
    cls: new () => T,
    payload: Record<string, unknown>,
  ): Promise<T> {
    const inst = plainToInstance(cls, payload);
    const errors = await validate(inst, { whitelist: true, forbidUnknownValues: false });
    if (errors.length) {
      throw AppException.unprocessable(
        errors.flatMap((e) => Object.values(e.constraints ?? {})).join('; ') || 'Invalid payload',
      );
    }
    return inst;
  }

  /** Same assignee rules as REST. Workers only touch their own assignment. */
  private async ownTask(
    user: JwtPayload,
    payload: Record<string, unknown>,
    action: 'start' | 'complete' | 'fail',
    manager: EntityManager,
  ): Promise<string> {
    const taskId = payload.taskId;
    if (typeof taskId !== 'string' || !/^[0-9a-f-]{36}$/i.test(taskId)) {
      throw AppException.unprocessable('payload.taskId must be a UUID');
    }
    const actor = actorOf(user);
    const task = await this.tasks.getTask(actor, taskId, manager);
    assertTaskAccess(actor, action, {
      tenantId: task.tenantId || actor.tenantId,
      assignedTo: task.assignedTo ?? null,
      status: task.status,
    });
    return taskId;
  }

  /**
   * The terminal may have worked offline for hours: keep the REAL start/finish time so
   * KPI and norm calibration are not polluted by sync latency. Ignored when implausible.
   */
  private async backdate(
    manager: { query: (text: string, params?: unknown[]) => Promise<unknown> },
    tenantId: string,
    taskId: string,
    column: 'started_at' | 'completed_at',
    occurredAt: string,
  ): Promise<void> {
    const t = Date.parse(occurredAt);
    const now = Date.now();
    if (Number.isNaN(t) || t > now + MAX_FUTURE_SKEW_MS || t < now - MAX_BACKDATE_MS) return;
    const at = new Date(Math.min(t, now)).toISOString();
    const guard =
      column === 'completed_at'
        ? 'AND $3::timestamptz >= COALESCE(started_at, assigned_at, $3::timestamptz)'
        : '';
    await manager.query(
      `UPDATE tasks SET ${column} = $3::timestamptz WHERE id = $1 AND tenant_id = $2 ${guard}`,
      [taskId, tenantId, at],
    );
  }

  // ── Pull ──────────────────────────────────────────────────────────────────────

  /**
   * Delta download for the terminal's local database.
   *  - tasks assigned to the caller (every status after the first sync, so completions /
   *    cancellations reach the device);
   *  - the scan catalogue (products, cells) for offline barcode resolution;
   *  - `taskData`: codes and stock rows of the caller's open tasks, to check scans without a network.
   * The returned cursor is taken BEFORE reading, so a concurrent write can only be
   * delivered twice (harmless — the client upserts), never missed.
   * The page cursor carries milliseconds (JS Date) while Postgres keeps microseconds, so paging
   * compares truncated times; otherwise rows written in one instant repeat the first page forever.
   */
  async pull(user: JwtPayload, q: PullQueryDto): Promise<Record<string, unknown>> {
    const [{ now }] = await this.dataSource.query(`SELECT NOW() AS now`);
    const snapshotAt = q.until ?? new Date(now).toISOString();
    const since = q.since ? new Date(Date.parse(q.since) - PULL_OVERLAP_MS).toISOString() : null;
    const afterUpdatedAt = q.afterUpdatedAt ?? null;
    const afterId = q.afterId ?? null;
    const snapshot = q.snapshot === 'true' || (!since && !afterUpdatedAt);
    const limit = Math.min(Math.max(q.limit ?? 100, 1), 200);

    const fetched = await this.dataSource.query(
      `
      SELECT id, warehouse_id AS "warehouseId", order_id AS "orderId", type, status, priority, title,
             description, assigned_to AS "assignedTo", due_at AS "dueAt",
             from_cell_id AS "fromCellId", to_cell_id AS "toCellId",
             product_id AS "productId", quantity, notes, updated_at AS "updatedAt",
             -- The loading scheme is large and is needed only while the task is open.
             CASE WHEN status IN ('ASSIGNED','IN_PROGRESS') THEN metadata
                  ELSE metadata - 'loadingPlan' END AS metadata
      FROM tasks
      WHERE tenant_id = $1 AND assigned_to = $2
        AND updated_at <= $3::timestamptz
        AND ($4::boolean = false OR status IN ('ASSIGNED','IN_PROGRESS'))
        AND ($9::uuid[] IS NULL OR warehouse_id = ANY($9::uuid[]))
        AND (
          ($5::timestamptz IS NULL AND ($6::timestamptz IS NULL OR updated_at > $6::timestamptz))
          OR (
            $5::timestamptz IS NOT NULL AND (
              date_trunc('milliseconds', updated_at) > $5::timestamptz
              OR (date_trunc('milliseconds', updated_at) = $5::timestamptz AND id > $7::uuid)
            )
          )
        )
      ORDER BY date_trunc('milliseconds', updated_at), id
      LIMIT $8
      `,
      [
        user.tenantId,
        user.sub,
        snapshotAt,
        snapshot,
        afterUpdatedAt,
        since,
        afterId,
        limit + 1,
        Array.isArray(user.read_warehouses) ? user.read_warehouses : null,
      ],
    );
    const tasks = fetched.slice(0, limit);
    const last = tasks[tasks.length - 1] as { updatedAt?: string | Date; id?: string } | undefined;
    const nextCursor =
      fetched.length > limit && last?.id
        ? `${new Date(last.updatedAt ?? snapshotAt).toISOString()}|${last.id}`
        : null;

    const products = afterUpdatedAt
      ? []
      : await this.dataSource.query(
          `SELECT id, sku, name, barcode, unit, is_active AS "isActive", updated_at AS "updatedAt"
           FROM products
           WHERE tenant_id = $1 AND ($2::timestamptz IS NULL OR updated_at > $2::timestamptz)`,
          [user.tenantId, since],
        );

    if (q.warehouseId) assertWarehouseScope(actorOf(user), q.warehouseId);
    const cells =
      afterUpdatedAt || !q.warehouseId
        ? []
        : await this.dataSource.query(
            `SELECT id, code, barcode, zone_id AS "zoneId", is_active AS "isActive", updated_at AS "updatedAt"
             FROM cells
             WHERE tenant_id = $1 AND warehouse_id = $2
               AND ($3::timestamptz IS NULL OR updated_at > $3::timestamptz)`,
            [user.tenantId, q.warehouseId, since],
          );

    // Once per pull, with the last page: the terminal replaces its previous copy. Null = keep it.
    const taskData = nextCursor
      ? null
      : await loadTaskData(this.dataSource, {
          tenantId: user.tenantId,
          userId: user.sub,
          warehouseIds: Array.isArray(user.read_warehouses) ? user.read_warehouses : null,
        });

    return {
      release: releaseOf(this.dataSource),
      cursor: snapshotAt,
      nextCursor,
      full: snapshot && !afterUpdatedAt,
      tasks,
      catalog: { products, cells },
      taskData: taskData && taskData.hash === q.taskDataHash ? null : taskData,
    };
  }
}

/** The newest migration of this build: android-BluePrint/field-test compares it with its own sources. */
function releaseOf({ migrations }: DataSource): string | null {
  const byTime = (a: string, b: string): number => Number(a.slice(-13)) - Number(b.slice(-13));
  return (
    migrations
      .map((m) => m.constructor.name)
      .sort(byTime)
      .pop() ?? null
  );
}

/** Sync payloads carry their own warehouse, which the HTTP guard cannot see: check it here. */
function assertWarehouseScope(actor: TaskActor, warehouseId: string): void {
  if (!isWarehouseAllowed(actor, warehouseId)) {
    throw AppException.forbidden('Нет доступа к указанному складу');
  }
}

function actorOf(user: JwtPayload): TaskActor {
  return {
    id: user.sub,
    tenantId: user.tenantId,
    role: user.role,
    readWarehouseIds: user.read_warehouses ?? null,
  };
}
