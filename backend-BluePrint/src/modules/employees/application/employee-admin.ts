import { HttpStatus } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { canManageRole, RoleAction } from '../../../shared/authorization/role-policy';
import { AppException } from '../../../shared/exceptions/app.exception';
import { Sql } from '../../inventory/application/services/stock-move';

export interface EmployeeRecord {
  id: string;
  tenantId: string;
  email: string;
  firstName: string;
  lastName: string;
  role: string;
  isActive: boolean;
}

const ROLES = ['SUPER_ADMIN', 'WAREHOUSE_ADMIN', 'MANAGER', 'WORKER', 'ANALYST'];

function assertRole(role: string): void {
  if (!ROLES.includes(role)) throw AppException.unprocessable(`Unknown role "${role}"`);
}

async function audit(
  sql: Sql,
  input: { tenantId: string; actorId: string; action: string; targetId: string; detail: unknown },
): Promise<void> {
  await sql.query(
    `INSERT INTO admin_actions (tenant_id, actor_id, action, target_id, detail)
     VALUES ($1, $2, $3, $4, $5::jsonb)`,
    [input.tenantId, input.actorId, input.action, input.targetId, JSON.stringify(input.detail)],
  );
}

/**
 * Server-side role policy for every employee write. Runs inside the caller's transaction.
 * Role changes, warehouse access and deactivation first lock the tenant's active SUPER_ADMIN rows in id order, so two
 * concurrent demotions serialise and the second one sees the first. The actor's role is re-read here,
 * not taken from the token. Returns the locked target row (null for CREATE).
 * `allowed` is the actor's warehouse allowlist: the target must have its own list, and inside this one.
 */
async function authorize(
  sql: Sql,
  input: {
    tenantId: string;
    actorId: string;
    userId?: string;
    action: RoleAction;
    newRole?: string;
    allowed?: string[] | null;
  },
): Promise<{ role: string; isActive: boolean } | null> {
  const guardsAdmins = input.action !== 'CREATE' && input.action !== 'EDIT';
  const admins = guardsAdmins
    ? ((await sql.query(
        `SELECT id FROM users WHERE tenant_id = $1 AND role = 'SUPER_ADMIN' AND is_active = true
         ORDER BY id FOR UPDATE`,
        [input.tenantId],
      )) as Array<{ id: string }>)
    : [];
  const actorRows = (await sql.query(
    `SELECT role FROM users WHERE id = $1 AND tenant_id = $2 AND is_active = true FOR SHARE`,
    [input.actorId, input.tenantId],
  )) as Array<{ role: string }>;
  const actorRole = actorRows[0]?.role;
  if (!actorRole) throw AppException.forbidden('Not allowed to manage employees');

  let target: { role: string; isActive: boolean } | null = null;
  if (input.userId) {
    const rows = (await sql.query(
      `SELECT role, is_active AS "isActive" FROM users WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
      [input.userId, input.tenantId],
    )) as Array<{ role: string; isActive: boolean }>;
    target = rows[0] ?? null;
    if (!target) throw AppException.notFound('Employee', input.userId);
    if (Array.isArray(input.allowed)) {
      // NULL (an employee without a restriction) is not contained in any list, so it is refused as well.
      const inside = await sql.query(
        `SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2 AND read_warehouse_ids <@ $3::uuid[]`,
        [input.userId, input.tenantId, input.allowed],
      );
      if (!inside.length) {
        throw new AppException(
          'WAREHOUSE_ACCESS_DENIED',
          'Доступ этого сотрудника шире вашего списка складов.',
          HttpStatus.FORBIDDEN,
        );
      }
    }
  }
  const allowed = canManageRole(
    { id: input.actorId, role: actorRole },
    { id: input.userId, role: target?.role ?? input.newRole ?? '' },
    input.action,
    input.newRole,
  );
  if (!allowed) throw AppException.forbidden('Not allowed to manage this role');

  const removesAdmin =
    target?.role === 'SUPER_ADMIN' &&
    target.isActive &&
    (input.action === 'DEACTIVATE' ||
      (input.action === 'CHANGE_ROLE' && input.newRole !== 'SUPER_ADMIN'));
  if (removesAdmin && !admins.some((row) => row.id !== input.userId)) {
    throw AppException.conflict(
      'Cannot remove the last active administrator; assign another SUPER_ADMIN first',
    );
  }
  return target;
}

async function revokeSessions(sql: Sql, tenantId: string, userId: string): Promise<void> {
  await sql.query(
    `UPDATE user_sessions SET revoked_at = now()
     WHERE user_id = $1 AND tenant_id = $2 AND revoked_at IS NULL`,
    [userId, tenantId],
  );
}

/** employee_warehouses has no foreign key to warehouses, so another organisation's id would be stored. */
async function assertOwnWarehouse(
  sql: Sql,
  input: { tenantId: string; warehouseId: string },
): Promise<void> {
  const found = await sql.query(`SELECT id FROM warehouses WHERE id = $1 AND tenant_id = $2`, [
    input.warehouseId,
    input.tenantId,
  ]);
  if (!found.length) throw AppException.notFound('Warehouse', input.warehouseId);
}

/**
 * Creates a login the issued password and PIN can pass. Role is stored on the user row.
 * The new login gets the creator's warehouse allowlist, so nobody can issue access wider than their own.
 */
export async function createEmployee(
  sql: Sql,
  input: {
    id: string;
    tenantId: string;
    actorId: string;
    email: string;
    password: string;
    pin?: string | null;
    firstName: string;
    lastName: string;
    role: string;
    warehouseId: string;
    allowed?: string[] | null;
  },
): Promise<EmployeeRecord> {
  assertRole(input.role);
  await authorize(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'CREATE',
    newRole: input.role,
  });
  if (input.password.length < 8)
    throw AppException.unprocessable('Password must be at least 8 characters');
  await assertOwnWarehouse(sql, input);
  const email = input.email.trim().toLowerCase();
  const emailTaken = () => AppException.alreadyExists('Email is already used in this tenant');
  // Asked first: the plan limit trigger runs before the unique index and would answer instead of it.
  const known = await sql.query(`SELECT 1 FROM users WHERE tenant_id = $1 AND email = $2`, [
    input.tenantId,
    email,
  ]);
  if ((known as unknown[]).length) throw emailTaken();
  const passwordHash = await bcrypt.hash(input.password, 12);
  const pinHash = input.pin ? await bcrypt.hash(input.pin, 10) : null;
  const inserted = (await sql.query(
    `INSERT INTO users (id, tenant_id, email, password_hash, pin_hash, first_name, last_name, role, is_active, read_warehouse_ids)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, $9::uuid[])
     ON CONFLICT (tenant_id, email) DO NOTHING
     RETURNING id`,
    [
      input.id,
      input.tenantId,
      email,
      passwordHash,
      pinHash,
      input.firstName,
      input.lastName,
      input.role,
      input.allowed ?? null,
    ],
  )) as Array<{ id: string }>;
  if (!inserted.length) throw emailTaken();
  await sql.query(
    `INSERT INTO employee_warehouses (tenant_id, user_id, warehouse_id) VALUES ($1, $2, $3)`,
    [input.tenantId, input.id, input.warehouseId],
  );
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'CREATE',
    targetId: input.id,
    detail: { role: input.role, warehouseId: input.warehouseId },
  });
  return {
    id: input.id,
    tenantId: input.tenantId,
    email,
    firstName: input.firstName,
    lastName: input.lastName,
    role: input.role,
    isActive: true,
  };
}

/** Profile text only. The role column is not in this statement. */
export async function updateEmployeeProfile(
  sql: Sql,
  input: {
    tenantId: string;
    actorId: string;
    userId: string;
    firstName: string;
    lastName: string;
    allowed?: string[] | null;
  },
): Promise<void> {
  await authorize(sql, { ...input, action: 'EDIT' });
  const updated = (await sql.query(
    `UPDATE users SET first_name = $3, last_name = $4
     WHERE id = $1 AND tenant_id = $2
     RETURNING id`,
    [input.userId, input.tenantId, input.firstName, input.lastName],
  )) as unknown[];
  if (!updated.length) throw AppException.notFound('Employee', input.userId);
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'PROFILE',
    targetId: input.userId,
    detail: { firstName: input.firstName, lastName: input.lastName },
  });
}

/** Role changes are a separate command. Old and new role go to the admin log; open sessions end. */
export async function changeEmployeeRole(
  sql: Sql,
  input: {
    tenantId: string;
    actorId: string;
    userId: string;
    role: string;
    allowed?: string[] | null;
  },
): Promise<void> {
  assertRole(input.role);
  const target = await authorize(sql, { ...input, action: 'CHANGE_ROLE', newRole: input.role });
  await sql.query(`UPDATE users SET role = $3 WHERE id = $1 AND tenant_id = $2`, [
    input.userId,
    input.tenantId,
    input.role,
  ]);
  await revokeSessions(sql, input.tenantId, input.userId);
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'ROLE',
    targetId: input.userId,
    detail: { from: target!.role, to: input.role },
  });
}

/**
 * `warehouseIds` null opens every warehouse. Nobody grants more than their own list (`allowed`).
 * The list is read from the database on every request, so open sessions follow it without a new sign-in.
 * Closed warehouses also stop offering the employee for tasks and shifts.
 */
export async function setWarehouseAccess(
  sql: Sql,
  input: {
    tenantId: string;
    actorId: string;
    userId: string;
    warehouseIds: string[] | null;
    allowed?: string[] | null;
  },
): Promise<void> {
  const target = await authorize(sql, { ...input, action: 'CHANGE_ACCESS' });
  const { allowed } = input;
  const ids = input.warehouseIds && [...new Set(input.warehouseIds.map((id) => id.toLowerCase()))];
  if (Array.isArray(allowed) && !ids?.every((id) => allowed.includes(id))) {
    throw new AppException(
      'WAREHOUSE_ACCESS_DENIED',
      'Нельзя выдать доступ шире вашего списка складов.',
      HttpStatus.FORBIDDEN,
    );
  }
  if (ids) {
    const known = await sql.query(
      `SELECT id FROM warehouses WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
      [input.tenantId, ids],
    );
    if (known.length !== ids.length) throw AppException.notFound('Warehouse', ids.join(', '));
    await assertNoOpenWork(sql, input, '<> ALL', ids);
    await sql.query(
      `DELETE FROM employee_warehouses
       WHERE tenant_id = $1 AND user_id = $2 AND warehouse_id <> ALL($3::uuid[])`,
      [input.tenantId, input.userId, ids],
    );
  }
  const [before] = (await sql.query(
    `SELECT read_warehouse_ids AS ids FROM users WHERE id = $1 AND tenant_id = $2`,
    [input.userId, input.tenantId],
  )) as Array<{ ids: string[] | null }>;
  await sql.query(
    `UPDATE users SET read_warehouse_ids = $3::uuid[] WHERE id = $1 AND tenant_id = $2`,
    [input.userId, input.tenantId, ids],
  );
  if (ids && target!.role === 'SUPER_ADMIN') {
    // Two administrators limiting each other at once would leave nobody able to lift the limits.
    const free = await sql.query(
      `SELECT 1 FROM users WHERE tenant_id = $1 AND role = 'SUPER_ADMIN' AND is_active
         AND read_warehouse_ids IS NULL LIMIT 1`,
      [input.tenantId],
    );
    if (!free.length)
      throw AppException.conflict('At least one administrator must keep access to every warehouse');
  }
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'WAREHOUSE_ACCESS',
    targetId: input.userId,
    detail: { from: before.ids, to: ids },
  });
}

/** Deactivation removes sign-in and open sessions. */
export async function deactivateEmployee(
  sql: Sql,
  input: { tenantId: string; actorId: string; userId: string; allowed?: string[] | null },
): Promise<void> {
  const target = await authorize(sql, { ...input, action: 'DEACTIVATE' });
  await sql.query(`UPDATE users SET is_active = false WHERE id = $1 AND tenant_id = $2`, [
    input.userId,
    input.tenantId,
  ]);
  await revokeSessions(sql, input.tenantId, input.userId);
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'DEACTIVATE',
    targetId: input.userId,
    detail: { role: target!.role },
  });
}

/** Whoever may deactivate may bring back. The plan limit is held by the trigger on users (enforce_plan_limit). */
export async function activateEmployee(
  sql: Sql,
  input: { tenantId: string; actorId: string; userId: string; allowed?: string[] | null },
): Promise<void> {
  const target = await authorize(sql, { ...input, action: 'DEACTIVATE' });
  await sql.query(`UPDATE users SET is_active = true WHERE id = $1 AND tenant_id = $2`, [
    input.userId,
    input.tenantId,
  ]);
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'ACTIVATE',
    targetId: input.userId,
    detail: { role: target!.role },
  });
}

/** A new PIN ends every session opened with the old one. Sessions opened with a password stay. */
export async function setEmployeePin(
  sql: Sql,
  input: {
    tenantId: string;
    actorId: string;
    userId: string;
    pin: string;
    allowed?: string[] | null;
  },
): Promise<void> {
  if (!/^\d{4,6}$/.test(input.pin)) throw AppException.unprocessable('PIN must be 4 to 6 digits');
  await authorize(sql, { ...input, action: 'EDIT' });
  const pinHash = await bcrypt.hash(input.pin, 10);
  const updated = (await sql.query(
    `UPDATE users SET pin_hash = $3 WHERE id = $1 AND tenant_id = $2 RETURNING id`,
    [input.userId, input.tenantId, pinHash],
  )) as unknown[];
  if (!updated.length) throw AppException.notFound('Employee', input.userId);
  // A session that does not say how it was opened may be a PIN one.
  await sql.query(
    `UPDATE user_sessions SET revoked_at = now()
     WHERE user_id = $1 AND tenant_id = $2 AND revoked_at IS NULL AND pin IS DISTINCT FROM false`,
    [input.userId, input.tenantId],
  );
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'PIN',
    targetId: input.userId,
    detail: {},
  });
}

const MAX_SHIFT_MS = 24 * 60 * 60_000;

export async function addEmployeeShift(
  sql: Sql,
  input: {
    id: string;
    tenantId: string;
    actorId: string;
    userId: string;
    warehouseId: string;
    startsAt: string;
    endsAt: string;
  },
): Promise<void> {
  await authorize(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    userId: input.userId,
    action: 'EDIT',
  });
  const length = Date.parse(input.endsAt) - Date.parse(input.startsAt);
  if (!(length > 0 && length <= MAX_SHIFT_MS))
    throw AppException.unprocessable('A shift must end after it starts and last at most 24 hours');
  await assertAssignable(sql, {
    tenantId: input.tenantId,
    userId: input.userId,
    warehouseId: input.warehouseId,
  });
  // On any warehouse: a person works one shift at a time. authorize() locked the user row, so two requests cannot both pass.
  const overlaps = await sql.query(
    `SELECT 1 AS overlap FROM employee_shifts
     WHERE tenant_id = $1 AND user_id = $2 AND starts_at < $4 AND ends_at > $3 LIMIT 1`,
    [input.tenantId, input.userId, input.startsAt, input.endsAt],
  );
  if (overlaps.length)
    throw AppException.conflict('У сотрудника уже есть смена в это время. Сначала снимите её');
  await sql.query(
    `INSERT INTO employee_shifts (id, tenant_id, user_id, warehouse_id, starts_at, ends_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [input.id, input.tenantId, input.userId, input.warehouseId, input.startsAt, input.endsAt],
  );
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'SHIFT',
    targetId: input.userId,
    detail: { warehouseId: input.warehouseId, startsAt: input.startsAt, endsAt: input.endsAt },
  });
}

/** A shift that has not started is deleted; a running one ends now, so the hours worked stay on record. */
export async function cancelEmployeeShift(
  sql: Sql,
  input: {
    tenantId: string;
    actorId: string;
    userId: string;
    warehouseId: string;
    shiftId: string;
  },
): Promise<void> {
  await authorize(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    userId: input.userId,
    action: 'EDIT',
  });
  const key = [input.shiftId, input.tenantId, input.userId, input.warehouseId];
  const same = `id = $1 AND tenant_id = $2 AND user_id = $3 AND warehouse_id = $4`;
  const deleted = await sql.query(
    `DELETE FROM employee_shifts WHERE ${same} AND starts_at >= now() RETURNING id`,
    key,
  );
  const ended = deleted.length
    ? []
    : await sql.query(
        `UPDATE employee_shifts SET ends_at = now()
         WHERE ${same} AND starts_at < now() AND ends_at > now() RETURNING id`,
        key,
      );
  if (!deleted.length && !ended.length) throw AppException.notFound('Active shift', input.shiftId);
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: deleted.length ? 'SHIFT_CANCEL' : 'SHIFT_END',
    targetId: input.userId,
    detail: { warehouseId: input.warehouseId, shiftId: input.shiftId },
  });
}

async function assertNoOpenWork(
  sql: Sql,
  input: { tenantId: string; userId: string },
  match: '= ANY' | '<> ALL',
  warehouseIds: string[],
): Promise<void> {
  const busy = await sql.query(
    `SELECT 1 AS busy FROM tasks
     WHERE tenant_id = $1 AND assigned_to = $2 AND warehouse_id ${match}($3::uuid[])
       AND status IN ('ASSIGNED','IN_PROGRESS')
     UNION ALL
     SELECT 1 FROM employee_shifts
     WHERE tenant_id = $1 AND user_id = $2 AND warehouse_id ${match}($3::uuid[]) AND ends_at > now()
     LIMIT 1`,
    [input.tenantId, input.userId, warehouseIds],
  );
  if (busy.length)
    throw AppException.conflict('Employee still has open tasks or shifts on this warehouse');
}

/**
 * Lets an existing employee get tasks and shifts on one more warehouse. Repeating it changes nothing.
 * Refused when the employee's own access list excludes it: they could not open the work given to them.
 */
export async function attachEmployee(
  sql: Sql,
  input: { tenantId: string; actorId: string; userId: string; warehouseId: string },
): Promise<void> {
  const target = await authorize(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    userId: input.userId,
    action: 'EDIT',
  });
  if (!target?.isActive) throw AppException.unprocessable('Cannot assign an inactive employee');
  await assertOwnWarehouse(sql, input);
  const open = await sql.query(
    `SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2
       AND (read_warehouse_ids IS NULL OR $3::uuid = ANY(read_warehouse_ids))`,
    [input.userId, input.tenantId, input.warehouseId],
  );
  if (!open.length)
    throw AppException.unprocessable('Employee has no access to this warehouse; grant it first');
  const added = await sql.query(
    `INSERT INTO employee_warehouses (tenant_id, user_id, warehouse_id) VALUES ($1, $2, $3)
     ON CONFLICT DO NOTHING RETURNING user_id`,
    [input.tenantId, input.userId, input.warehouseId],
  );
  if (!added.length) return;
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'WAREHOUSE_ADD',
    targetId: input.userId,
    detail: { warehouseId: input.warehouseId },
  });
}

/** Refused while the employee still has work or a shift there, so neither is left without a person. */
export async function detachEmployee(
  sql: Sql,
  input: { tenantId: string; actorId: string; userId: string; warehouseId: string },
): Promise<void> {
  await authorize(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    userId: input.userId,
    action: 'EDIT',
  });
  await assertNoOpenWork(sql, input, '= ANY', [input.warehouseId]);
  const removed = await sql.query(
    `DELETE FROM employee_warehouses
     WHERE tenant_id = $1 AND user_id = $2 AND warehouse_id = $3 RETURNING user_id`,
    [input.tenantId, input.userId, input.warehouseId],
  );
  if (!removed.length) return;
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'WAREHOUSE_REMOVE',
    targetId: input.userId,
    detail: { warehouseId: input.warehouseId },
  });
}

/** Active user of this tenant who is assigned to the warehouse. */
export async function assertAssignable(
  sql: Sql,
  input: { tenantId: string; userId: string; warehouseId: string },
): Promise<void> {
  const rows = (await sql.query(
    `SELECT u.is_active AS "isActive", w.warehouse_id AS "warehouseId"
     FROM users u
     LEFT JOIN employee_warehouses w
       ON w.user_id = u.id AND w.tenant_id = u.tenant_id AND w.warehouse_id = $3
     WHERE u.id = $1 AND u.tenant_id = $2`,
    [input.userId, input.tenantId, input.warehouseId],
  )) as Array<{ isActive: boolean; warehouseId: string | null }>;
  const row = rows[0];
  if (!row) throw AppException.notFound('Employee', input.userId);
  if (!row.isActive) throw AppException.unprocessable('Cannot assign an inactive employee');
  if (!row.warehouseId)
    throw AppException.unprocessable('Employee is not assigned to this warehouse');
}

/** Sign-in lookup. Inactive users are absent, so deactivation revokes password login. */
export async function findActiveLogin(
  sql: Sql,
  input: { tenantId: string; email: string },
): Promise<{ id: string; passwordHash: string; pinHash: string | null; role: string } | null> {
  const rows = (await sql.query(
    `SELECT id, password_hash AS "passwordHash", pin_hash AS "pinHash", role
     FROM users
     WHERE tenant_id = $1 AND lower(email) = lower($2) AND is_active = true`,
    [input.tenantId, input.email],
  )) as Array<{ id: string; passwordHash: string; pinHash: string | null; role: string }>;
  return rows[0] ?? null;
}

/** Workers who are active, on this warehouse, and inside a shift at `at`. */
export async function listAvailable(
  sql: Sql,
  input: { tenantId: string; warehouseId: string; at: string },
): Promise<string[]> {
  const rows = (await sql.query(
    `SELECT u.id
     FROM users u
     JOIN employee_warehouses w ON w.user_id = u.id AND w.tenant_id = u.tenant_id AND w.warehouse_id = $2
     JOIN employee_shifts s ON s.user_id = u.id AND s.tenant_id = u.tenant_id AND s.warehouse_id = $2
     WHERE u.tenant_id = $1 AND u.is_active = true AND s.starts_at <= $3 AND s.ends_at > $3
     ORDER BY u.id`,
    [input.tenantId, input.warehouseId, input.at],
  )) as Array<{ id: string }>;
  return rows.map((row) => row.id);
}
