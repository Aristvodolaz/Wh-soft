import { Sql } from '../../inventory/application/services/stock-move';

/** Test helper: in-memory users table for employee-admin specs. Not production code. */
export const T = 'tenant-a';
export const OTHER_T = 'tenant-b';

export interface Row {
  id: string;
  tenantId: string;
  role: string;
  isActive: boolean;
}

/** In-memory stand-in for the statements employee-admin issues. Unknown SQL fails the test. */
export function fakeDb(rows: Row[]) {
  const users = new Map(rows.map((r) => [r.id, { ...r }]));
  const revoked: string[] = [];
  const audits: Array<{
    action: string;
    targetId: string;
    detail: unknown;
    actorId: string;
    tenantId: string;
  }> = [];
  const sql: Sql = {
    async query(text, params = []) {
      const p = params as string[];
      const find = (id: string, tenantId: string) => {
        const u = users.get(id);
        return u && u.tenantId === tenantId ? u : undefined;
      };
      if (text.includes(`role = 'SUPER_ADMIN' AND is_active = true`)) {
        return [...users.values()]
          .filter((u) => u.tenantId === p[0] && u.role === 'SUPER_ADMIN' && u.isActive)
          .map((u) => ({ id: u.id }));
      }
      if (text.startsWith('SELECT role FROM users')) {
        const u = find(p[0], p[1]);
        return u && u.isActive ? [{ role: u.role }] : [];
      }
      if (text.startsWith('SELECT role, is_active')) {
        const u = find(p[0], p[1]);
        return u ? [{ role: u.role, isActive: u.isActive }] : [];
      }
      if (text.startsWith('UPDATE users SET role')) {
        find(p[0], p[1])!.role = p[2];
        return [];
      }
      if (text.startsWith('UPDATE users SET is_active = false')) {
        find(p[0], p[1])!.isActive = false;
        return [];
      }
      if (text.startsWith('UPDATE users SET is_active = true')) {
        find(p[0], p[1])!.isActive = true;
        return [];
      }
      if (text.includes('UPDATE user_sessions')) {
        revoked.push(p[0]);
        return [];
      }
      if (text.includes('INSERT INTO admin_actions')) {
        audits.push({
          tenantId: p[0],
          actorId: p[1],
          action: p[2],
          targetId: p[3],
          detail: JSON.parse(p[4]),
        });
        return [];
      }
      if (text.includes('INSERT INTO users')) {
        users.set(p[0], { id: p[0], tenantId: p[1], role: p[7], isActive: true });
        return [{ id: p[0] }];
      }
      if (/^(UPDATE users SET (first_name|pin_hash))/.test(text)) return [{ id: p[0] }];
      if (text.includes('INSERT INTO employee_warehouses')) return [];
      if (text.includes('FROM warehouses')) return [{ id: p[0] }];
      if (text.includes('FROM users u')) return [{ isActive: true, warehouseId: p[2] }];
      if (text.includes('AND email = $2')) return [];
      if (text.includes('employee_shifts')) return [];
      throw new Error(`unexpected SQL: ${text}`);
    },
  };
  return { sql, users, revoked, audits };
}

export const base = (): Row[] => [
  { id: 'admin1', tenantId: T, role: 'SUPER_ADMIN', isActive: true },
  { id: 'wadmin', tenantId: T, role: 'WAREHOUSE_ADMIN', isActive: true },
  { id: 'mgr', tenantId: T, role: 'MANAGER', isActive: true },
  { id: 'mgr2', tenantId: T, role: 'MANAGER', isActive: true },
  { id: 'worker', tenantId: T, role: 'WORKER', isActive: true },
  { id: 'analyst', tenantId: T, role: 'ANALYST', isActive: true },
  { id: 'foreignAdmin', tenantId: OTHER_T, role: 'SUPER_ADMIN', isActive: true },
  { id: 'foreignWorker', tenantId: OTHER_T, role: 'WORKER', isActive: true },
];
