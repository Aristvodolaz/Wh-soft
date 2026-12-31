import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { rowsOf } from '../../../../shared/database/rows-of';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import { assertCanTakeTask } from '../../../tasks/application/services/task-lifecycle';
import { Sql } from '../../../inventory/application/services/stock-move';
import { TaskType } from '../../../tasks/domain/entities/task.entity';
import { distributeTasks, UnassignedReason } from '../../domain/workforce/distribution';
import { liveLoad } from '../../domain/workforce/live';
import { normMinutes } from '../../domain/workforce/workload';
import { EmployeeTasksDto, MAX_DISTRIBUTED_TASKS } from '../dto/workforce.dto';
import { StaffLoad, WorkforceService } from './workforce.service';

export interface DistributionProposal {
  generatedAt: Date;
  /** Employees on shift now, with the load they have already. */
  employees: StaffLoad[];
  /** Most urgent first. `userId` null: nobody suits, see `reason`. */
  tasks: Array<{
    id: string;
    title: string;
    type: string;
    priority: string;
    dueAt: Date | null;
    normMinutes: number;
    userId: string | null;
    reason: UnassignedReason | null;
  }>;
  /** All free tasks of the warehouse; more than `tasks` when the proposal was cut. */
  freeTasks: number;
}

@Injectable()
export class DispatchService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly workforce: WorkforceService,
    private readonly scope: CommandScopeService,
  ) {}

  /** Changes nothing: the manager looks, corrects and then applies. */
  async propose(tenantId: string, warehouseId: string): Promise<DistributionProposal> {
    const { now, staff, tasks, norms, coefs } = await this.workforce.snapshot(
      tenantId,
      warehouseId,
    );
    const load = liveLoad({
      now,
      idleMinutes: Infinity,
      employees: staff,
      tasks,
      finished: [],
      norms,
      coefficients: coefs,
    });
    const employees = this.workforce.staffLoad(staff, load, coefs).filter((e) => e.shiftEnd);
    const free = tasks.filter((t) => t.status === 'PENDING' && !t.assignedTo);
    const offered = free.slice(0, MAX_DISTRIBUTED_TASKS);
    const { assignments, unassigned } = distributeTasks(
      offered,
      employees.map((e) => ({ ...e, capacityMinutes: e.capacityMinutes ?? 0 })),
      norms,
    );
    const chosen = new Map(assignments.map((a) => [a.taskId, a.userId]));
    const reasons = new Map(unassigned.map((u) => [u.taskId, u.reason]));
    return {
      generatedAt: now,
      employees,
      tasks: offered.map((t) => ({
        id: t.id,
        title: t.title,
        type: t.type,
        priority: t.priority,
        dueAt: t.dueAt,
        normMinutes: Math.round(normMinutes(norms, t.type, t.quantity) * 10) / 10,
        userId: chosen.get(t.id) ?? null,
        reason: reasons.get(t.id) ?? null,
      })),
      freeTasks: free.length,
    };
  }

  /**
   * One transaction. An employee who may no longer take the work refuses the whole proposal, because it is out
   * of date. A task taken or cancelled meanwhile is left as it is and returned in `skipped`: on a working
   * warehouse somebody always claims one. Repeating the call assigns nothing more.
   * Screens learn about the change from the row trigger; hundreds of task.assigned events would be noise.
   */
  async apply(
    actor: { tenantId: string; id: string },
    warehouseId: string,
    assignments: EmployeeTasksDto[],
  ): Promise<{ assigned: number; skipped: string[] }> {
    const { tenantId } = actor;
    const pairs = assignments.flatMap((a) => a.taskIds.map((id) => ({ id, userId: a.userId })));
    if (pairs.length > MAX_DISTRIBUTED_TASKS)
      throw AppException.unprocessable(
        `За один раз можно распределить не больше ${MAX_DISTRIBUTED_TASKS} заданий`,
      );
    const userOf = new Map(pairs.map((p) => [p.id, p.userId]));
    if (userOf.size !== pairs.length)
      throw AppException.unprocessable('Одно задание указано несколько раз');

    return this.dataSource.transaction(async (manager) => {
      await this.scope.assertCommand({ tenantId, warehouseId }, manager);
      const userIds = [...new Set(userOf.values())];
      const people: Array<{ id: string; name: string; fits: boolean }> = await manager.query(
        `SELECT u.id, u.first_name || ' ' || u.last_name AS name,
                (u.is_active AND EXISTS (
                  SELECT 1 FROM employee_shifts s
                  WHERE s.tenant_id = u.tenant_id AND s.user_id = u.id AND s.warehouse_id = $3::uuid
                    AND s.starts_at <= NOW() AND s.ends_at > NOW())) AS fits
         FROM users u WHERE u.tenant_id = $1 AND u.id = ANY($2::uuid[])
         ORDER BY u.id FOR SHARE OF u`,
        [tenantId, userIds, warehouseId],
      );
      if (people.length !== userIds.length)
        throw AppException.unprocessable('Сотрудник не найден. Обновите предложение');
      const unfit = people.find((p) => !p.fits);
      if (unfit)
        throw AppException.unprocessable(
          `${unfit.name}: смена закончилась или учётная запись отключена. Обновите предложение`,
        );

      // A row locked by someone else is being taken right now. Not waiting for it also rules out deadlocks.
      const free: Array<{ id: string; type: TaskType }> = await manager.query(
        `SELECT id, type::text AS type FROM tasks
         WHERE tenant_id = $1 AND warehouse_id = $2 AND id = ANY($3::uuid[])
           AND status = 'PENDING' AND assigned_to IS NULL
         FOR UPDATE SKIP LOCKED`,
        [tenantId, warehouseId, [...userOf.keys()]],
      );
      // The same check as a manual assignment, once per employee and task type.
      const kinds = new Map(
        free.map((t) => [
          `${userOf.get(t.id)} ${t.type}`,
          { userId: userOf.get(t.id)!, type: t.type },
        ]),
      );
      const sql: Sql = { query: async (text, params) => rowsOf(await manager.query(text, params)) };
      for (const kind of kinds.values())
        await assertCanTakeTask(sql, { tenantId, warehouseId, ...kind, byManager: true });
      const saved = rowsOf(
        await manager.query(
          `UPDATE tasks t SET status = 'ASSIGNED', assigned_to = v.user_id, assigned_at = NOW()
           FROM unnest($2::uuid[], $3::uuid[]) AS v(task_id, user_id)
           WHERE t.id = v.task_id AND t.tenant_id = $1
           RETURNING t.id`,
          [tenantId, free.map((t) => t.id), free.map((t) => userOf.get(t.id))],
        ),
      ) as Array<{ id: string }>;
      if (saved.length) {
        await manager.query(
          `INSERT INTO admin_actions (tenant_id, actor_id, action, target_id, detail)
           VALUES ($1, $2, 'TASKS_DISTRIBUTE', $3, $4)`,
          [
            tenantId,
            actor.id,
            warehouseId,
            JSON.stringify({ tasks: saved.length, employees: userIds.length }),
          ],
        );
      }
      const done = new Set(saved.map((t) => t.id));
      return {
        assigned: saved.length,
        skipped: [...userOf.keys()].filter((id) => !done.has(id)),
      };
    });
  }
}
