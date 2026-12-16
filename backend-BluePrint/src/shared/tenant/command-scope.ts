import { AppException } from '../exceptions/app.exception';

/**
 * Tenant isolation is application checks plus composite foreign keys.
 * Every command loads warehouse, zone, cell, product, order, inventory item,
 * and assignee by id and rejects a row whose tenant or warehouse does not match,
 * or a resource that is inactive, before any write.
 * Composite foreign keys (tenant_id, id) stop a direct SQL update from linking
 * another tenant's row. That is not Row Level Security. RLS is a separate decision.
 */
export interface ScopedRow {
  id: string;
  tenantId: string;
  warehouseId?: string | null;
  isActive?: boolean;
  zoneType?: string | null;
  zoneWarehouseId?: string | null;
  zoneActive?: boolean;
}

export interface ScopeCommand {
  tenantId: string;
  warehouseId: string;
  zone?: ScopedRow | null;
  cells?: Array<ScopedRow | null>;
  products?: Array<ScopedRow | null>;
  order?: ScopedRow | null;
  inventoryItem?: ScopedRow | null;
  assignee?: ScopedRow | null;
  /** Set when a destination cell must accept stored stock. */
  destinationIsStore?: boolean;
}

const STORE_ZONES = new Set(['STORAGE', 'RECEIVING', 'STAGING', 'RETURNS', 'HAZMAT', 'COLD']);

export function assertCommandScope(command: ScopeCommand): void {
  if (!command.tenantId || !command.warehouseId) {
    throw AppException.unprocessable('Tenant and warehouse are required');
  }
  if (command.zone) {
    requireSameTenant('Zone', command.zone, command.tenantId);
    requireSameWarehouse('Zone', command.zone, command.warehouseId);
    requireActive('Zone', command.zone);
  }
  for (const cell of command.cells ?? []) {
    if (!cell) throw AppException.notFound('Cell');
    requireSameTenant('Cell', cell, command.tenantId);
    requireSameWarehouse('Cell', cell, command.warehouseId);
    requireActive('Cell', cell);
    if (cell.zoneWarehouseId && cell.zoneWarehouseId !== command.warehouseId) {
      throw AppException.unprocessable('Cell zone does not belong to this warehouse');
    }
    if (cell.zoneActive === false) {
      throw AppException.unprocessable('Cell zone is inactive');
    }
    if (command.destinationIsStore && cell.zoneType && !STORE_ZONES.has(cell.zoneType)) {
      throw AppException.unprocessable(`Zone type ${cell.zoneType} cannot store inventory`);
    }
  }
  for (const product of command.products ?? []) {
    if (!product) throw AppException.notFound('Product');
    requireSameTenant('Product', product, command.tenantId);
    requireActive('Product', product);
  }
  if (command.order) {
    requireSameTenant('Order', command.order, command.tenantId);
    requireSameWarehouse('Order', command.order, command.warehouseId);
  }
  if (command.inventoryItem) {
    requireSameTenant('InventoryItem', command.inventoryItem, command.tenantId);
    requireSameWarehouse('InventoryItem', command.inventoryItem, command.warehouseId);
  }
  if (command.assignee) {
    requireSameTenant('User', command.assignee, command.tenantId);
    requireActive('User', command.assignee);
  }
}

function requireSameTenant(label: string, row: ScopedRow, tenantId: string): void {
  if (row.tenantId !== tenantId) {
    throw AppException.unprocessable(`${label} does not belong to this tenant`);
  }
}

function requireSameWarehouse(label: string, row: ScopedRow, warehouseId: string): void {
  if (row.warehouseId && row.warehouseId !== warehouseId) {
    throw AppException.unprocessable(`${label} does not belong to this warehouse`);
  }
}

function requireActive(label: string, row: ScopedRow): void {
  if (row.isActive === false) {
    throw AppException.unprocessable(`${label} is inactive`);
  }
}

/** True only when the child and parent share a tenant and the same id. A foreign tenant fails. */
export function compositeLinkAllowed(
  childTenantId: string,
  parentTenantId: string,
  childForeignId: string,
  parentId: string,
): boolean {
  return childTenantId === parentTenantId && childForeignId === parentId;
}
