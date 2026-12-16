import * as bcrypt from 'bcryptjs';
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

/** Creates a login the issued password and PIN can pass. Role is stored on the user row. */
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
  },
): Promise<EmployeeRecord> {
  assertRole(input.role);
  if (input.password.length < 8)
    throw AppException.unprocessable('Password must be at least 8 characters');
  const email = input.email.trim().toLowerCase();
  const passwordHash = await bcrypt.hash(input.password, 12);
  const pinHash = input.pin ? await bcrypt.hash(input.pin, 10) : null;
  const inserted = (await sql.query(
    `INSERT INTO users (id, tenant_id, email, password_hash, pin_hash, first_name, last_name, role, is_active)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true)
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
    ],
  )) as Array<{ id: string }>;
  if (!inserted.length) throw AppException.conflict('Email is already used in this tenant');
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
  input: { tenantId: string; actorId: string; userId: string; firstName: string; lastName: string },
): Promise<void> {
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

/** Role changes are a separate command and are written to the admin log. */
export async function changeEmployeeRole(
  sql: Sql,
  input: { tenantId: string; actorId: string; userId: string; role: string },
): Promise<void> {
  assertRole(input.role);
  const updated = (await sql.query(
    `UPDATE users SET role = $3 WHERE id = $1 AND tenant_id = $2 RETURNING id`,
    [input.userId, input.tenantId, input.role],
  )) as unknown[];
  if (!updated.length) throw AppException.notFound('Employee', input.userId);
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'ROLE',
    targetId: input.userId,
    detail: { role: input.role },
  });
}

/** Deactivation removes sign-in and open sessions. */
export async function deactivateEmployee(
  sql: Sql,
  input: { tenantId: string; actorId: string; userId: string },
): Promise<void> {
  const updated = (await sql.query(
    `UPDATE users SET is_active = false WHERE id = $1 AND tenant_id = $2 RETURNING id`,
    [input.userId, input.tenantId],
  )) as unknown[];
  if (!updated.length) throw AppException.notFound('Employee', input.userId);
  await sql.query(
    `UPDATE user_sessions SET revoked_at = now()
     WHERE user_id = $1 AND tenant_id = $2 AND revoked_at IS NULL`,
    [input.userId, input.tenantId],
  );
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'DEACTIVATE',
    targetId: input.userId,
    detail: {},
  });
}

export async function setEmployeePin(
  sql: Sql,
  input: { tenantId: string; actorId: string; userId: string; pin: string },
): Promise<void> {
  if (!/^\d{4,6}$/.test(input.pin)) throw AppException.unprocessable('PIN must be 4 to 6 digits');
  const pinHash = await bcrypt.hash(input.pin, 10);
  const updated = (await sql.query(
    `UPDATE users SET pin_hash = $3 WHERE id = $1 AND tenant_id = $2 RETURNING id`,
    [input.userId, input.tenantId, pinHash],
  )) as unknown[];
  if (!updated.length) throw AppException.notFound('Employee', input.userId);
  await audit(sql, {
    tenantId: input.tenantId,
    actorId: input.actorId,
    action: 'PIN',
    targetId: input.userId,
    detail: {},
  });
}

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
  await assertAssignable(sql, {
    tenantId: input.tenantId,
    userId: input.userId,
    warehouseId: input.warehouseId,
  });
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
