import { Role } from '../types/role.enum';

/**
 * Who may manage which tenant role. Single server-side source for every employee write path.
 * - SUPER_ADMIN: every tenant role, only inside its own tenant (callers scope by tenant_id).
 * - WAREHOUSE_ADMIN: roles below it (MANAGER, WORKER, ANALYST), never peers or SUPER_ADMIN.
 * - MANAGER: WORKER only. ANALYST is excluded on purpose: PRODUCT_DECISIONS "Роли" grants WORKER only.
 * Platform roles (PLATFORM_SUPER_ADMIN, PLATFORM_ADMIN) are not tenant roles and are never manageable here.
 */
export const MANAGEABLE_ROLES: Readonly<Record<string, readonly Role[]>> = {
  [Role.SUPER_ADMIN]: [
    Role.SUPER_ADMIN,
    Role.WAREHOUSE_ADMIN,
    Role.MANAGER,
    Role.WORKER,
    Role.ANALYST,
  ],
  [Role.WAREHOUSE_ADMIN]: [Role.MANAGER, Role.WORKER, Role.ANALYST],
  [Role.MANAGER]: [Role.WORKER],
};

/** CREATE and CHANGE_ROLE carry a new role; EDIT covers profile, PIN and shifts. */
export type RoleAction = 'CREATE' | 'EDIT' | 'CHANGE_ROLE' | 'CHANGE_ACCESS' | 'DEACTIVATE';

export interface RoleActor {
  id: string;
  role: string;
}

/**
 * `target.role` is the current role (the new role for CREATE). `newRole` is required for CHANGE_ROLE.
 * Fails closed on unknown roles. Nobody changes the role or warehouse access of their own account, or deactivates it.
 */
export function canManageRole(
  actor: RoleActor,
  target: { id?: string; role: string },
  action: RoleAction,
  newRole?: string,
): boolean {
  const allowed = (MANAGEABLE_ROLES[actor.role] ?? []) as readonly string[];
  if (!allowed.includes(target.role)) return false;
  const self = target.id !== undefined && target.id === actor.id;
  if (self && action !== 'CREATE' && action !== 'EDIT') return false;
  if (action === 'CHANGE_ROLE') return newRole !== undefined && allowed.includes(newRole);
  return true;
}
