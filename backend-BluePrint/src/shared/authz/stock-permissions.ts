import { AppException } from '../exceptions/app.exception';
import { Role } from '../types/role.enum';

/**
 * Operation-level stock permissions. A route's @Roles only says who may call the route.
 * Some routes (POST /inventory/move, sync INVENTORY_MOVE) choose the operation from the
 * body, so the service checks the operation again. Sync reaches the same service.
 */
export const STOCK_PERMISSIONS = {
  /** INBOUND and RETURN: put stock into a cell (receiving). */
  'stock.receive': [Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER],
  /** TRANSFER: move stock between two cells (task work). */
  'stock.transfer': [Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER],
  /** OUTBOUND without a destination and DAMAGED: remove stock. Write-off class. */
  'stock.write_off': [Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER],
  /** Count correction (ADJUSTMENT). */
  'stock.adjust': [Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER],
} as const;

export type StockPermission = keyof typeof STOCK_PERMISSIONS;

/** Unknown movement types fail closed to the write-off permission. */
export function stockPermissionForMovement(type: string): StockPermission {
  switch (type) {
    case 'INBOUND':
    case 'RETURN':
      return 'stock.receive';
    case 'TRANSFER':
      return 'stock.transfer';
    case 'OUTBOUND':
    case 'DAMAGED':
      return 'stock.write_off';
    default:
      return 'stock.write_off';
  }
}

export function hasStockPermission(
  role: string | null | undefined,
  permission: StockPermission,
): boolean {
  return (STOCK_PERMISSIONS[permission] as readonly string[]).includes(role ?? '');
}

/** Reads the actor's current role for this tenant. A missing, inactive or foreign user is denied. */
export async function assertStockPermission(
  sql: { query(text: string, params?: unknown[]): Promise<unknown> },
  tenantId: string,
  userId: string,
  permission: StockPermission,
): Promise<void> {
  const rows = (await sql.query(
    `SELECT role FROM users WHERE id = $1 AND tenant_id = $2 AND is_active = true`,
    [userId, tenantId],
  )) as Array<{ role: string }>;
  if (!hasStockPermission(rows[0]?.role, permission)) {
    throw AppException.forbidden('Not allowed to perform this stock operation');
  }
}
