import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AppException } from '../exceptions/app.exception';
import { assertCommandScope, ScopedRow } from './command-scope';

export interface ScopeRequest {
  tenantId: string;
  warehouseId: string;
  zoneId?: string;
  cellIds?: Array<string | undefined>;
  destinationCellId?: string;
  productIds?: Array<string | undefined>;
  orderId?: string;
  inventoryItemId?: string;
  assigneeId?: string;
  movementType?: string;
}

/** The data source, or the caller's open transaction so that no second connection is taken. */
interface Db {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

const STORE_MOVES = new Set(['INBOUND', 'TRANSFER', 'RETURN', 'ADJUSTMENT']);

@Injectable()
export class CommandScopeService {
  constructor(private readonly dataSource: DataSource) {}

  /** Load referenced rows and reject a foreign, inactive, or wrong-warehouse id before write. */
  async assertCommand(request: ScopeRequest, db: Db = this.dataSource): Promise<void> {
    const warehouse = await this.one(
      db,
      `SELECT id, tenant_id AS "tenantId", is_active AS "isActive" FROM warehouses WHERE id = $1`,
      [request.warehouseId],
    );
    if (!warehouse) throw AppException.notFound('Warehouse', request.warehouseId);
    if (warehouse.tenantId !== request.tenantId) {
      throw AppException.unprocessable('Warehouse does not belong to this tenant');
    }
    if (warehouse.isActive === false) {
      throw AppException.unprocessable('Warehouse is inactive');
    }

    const zone = request.zoneId ? await this.zone(db, request.zoneId) : undefined;
    const cellIds = unique([...(request.cellIds ?? []), request.destinationCellId]);
    const cells = await Promise.all(cellIds.map((id) => this.cell(db, id)));
    const products = await Promise.all(
      unique(request.productIds).map((id) => this.product(db, id)),
    );
    const order = request.orderId ? await this.order(db, request.orderId) : undefined;
    const inventoryItem = request.inventoryItemId
      ? await this.item(db, request.inventoryItemId)
      : undefined;
    const assignee = request.assigneeId ? await this.user(db, request.assigneeId) : undefined;
    const otherCells = cells.filter((cell) => cell?.id !== request.destinationCellId);
    const destination = cells.find((cell) => cell?.id === request.destinationCellId);

    assertCommandScope({
      tenantId: request.tenantId,
      warehouseId: request.warehouseId,
      zone,
      cells: otherCells,
      products,
      order,
      inventoryItem,
      assignee,
    });
    if (request.destinationCellId) {
      assertCommandScope({
        tenantId: request.tenantId,
        warehouseId: request.warehouseId,
        cells: [destination ?? null],
        destinationIsStore: STORE_MOVES.has(request.movementType ?? 'TRANSFER'),
      });
    }
  }

  private zone(db: Db, id: string): Promise<ScopedRow | null> {
    return this.one(
      db,
      `SELECT id, tenant_id AS "tenantId", warehouse_id AS "warehouseId", is_active AS "isActive"
       FROM zones WHERE id = $1`,
      [id],
    );
  }

  private cell(db: Db, id: string): Promise<ScopedRow | null> {
    return this.one(
      db,
      `SELECT c.id, c.tenant_id AS "tenantId", c.warehouse_id AS "warehouseId", c.is_active AS "isActive",
              z.type AS "zoneType", z.warehouse_id AS "zoneWarehouseId", z.is_active AS "zoneActive"
       FROM cells c JOIN zones z ON z.id = c.zone_id WHERE c.id = $1`,
      [id],
    );
  }

  private product(db: Db, id: string): Promise<ScopedRow | null> {
    return this.one(
      db,
      `SELECT id, tenant_id AS "tenantId", is_active AS "isActive" FROM products WHERE id = $1`,
      [id],
    );
  }

  private order(db: Db, id: string): Promise<ScopedRow | null> {
    return this.one(
      db,
      `SELECT id, tenant_id AS "tenantId", warehouse_id AS "warehouseId" FROM orders WHERE id = $1`,
      [id],
    );
  }

  private item(db: Db, id: string): Promise<ScopedRow | null> {
    return this.one(
      db,
      `SELECT id, tenant_id AS "tenantId", warehouse_id AS "warehouseId" FROM inventory_items WHERE id = $1`,
      [id],
    );
  }

  private user(db: Db, id: string): Promise<ScopedRow | null> {
    return this.one(
      db,
      `SELECT id, tenant_id AS "tenantId", is_active AS "isActive" FROM users WHERE id = $1`,
      [id],
    );
  }

  private async one(db: Db, sql: string, params: string[]): Promise<ScopedRow | null> {
    const rows = (await db.query(sql, params)) as unknown[];
    return (rows[0] as ScopedRow | undefined) ?? null;
  }
}

function unique(ids: Array<string | undefined> | undefined): string[] {
  return [...new Set((ids ?? []).filter((id): id is string => !!id))];
}
