import { HttpStatus, Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { assertStockPermission } from '../../../shared/authz/stock-permissions';
import { AppException } from '../../../shared/exceptions/app.exception';
import { InventoryService } from '../../inventory/application/services/inventory.service';
import {
  decodeMovementCursor,
  encodeMovementCursor,
} from '../../inventory/application/services/movement-page';
import { MovementType } from '../../inventory/domain/entities/inventory-movement.entity';
import { claimAndApply, hashBody } from '../../sync/application/services/sync-ledger';
import { Capability } from '../domain/capability.model';
import { stockStatus, StockStatus } from '../domain/stock-status';
import { DefaultStorage } from './default-storage.service';
import { OrganizationService } from './organization.service';

export const OPENING_BALANCE_REFERENCE = 'OPENING_BALANCE';
const LEDGER_DEVICE = 'micro-web';
const REJECTED_STATUS: Record<string, HttpStatus> = {
  RESOURCE_NOT_FOUND: HttpStatus.NOT_FOUND,
  CONFLICT: HttpStatus.CONFLICT,
  FORBIDDEN: HttpStatus.FORBIDDEN,
};

export interface MicroProduct {
  id: string;
  sku: string;
  name: string;
  barcode: string | null;
  unit: string;
  lowStockThreshold: number;
  quantity: number;
  reserved: number;
  available: number;
  status: StockStatus;
  createdAt: string;
}

export interface MicroMovement {
  id: string;
  type: string;
  quantity: number;
  reason: string | null;
  isOpeningBalance: boolean;
  createdAt: string;
  productId: string;
  productName: string;
  sku: string;
  performedBy: string | null;
  performedByName: string | null;
}

export interface CreateProductCommand {
  idempotencyKey: string;
  name: string;
  sku?: string;
  barcode?: string;
  unit?: string;
  openingBalance: number;
  lowStockThreshold?: number;
}
export interface StockCommand {
  idempotencyKey: string;
  productId: string;
  quantity: number;
  /** Receive: note. Issue: reason. Stored in the movement notes. */
  note?: string;
}

type Replayed<T> = T & { replayed: boolean };
interface Row {
  [key: string]: any;
}

/**
 * MICRO command layer. Stock leaves through InventoryService.move (OUTBOUND), so permission,
 * scope, availability and movement rules are the engine's. The engine has no "add units" primitive
 * outside inbound orders, so receive writes one INBOUND movement and one balance row itself, with
 * the engine's own unique stock identity. Every command is claimed in the sync ledger
 * (tenant_id, op_id) in the same transaction as its effect, so a repeated key changes nothing.
 * Quantities are whole units: the schema stores integers.
 */
@Injectable()
export class MicroStockService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly organization: OrganizationService,
    private readonly inventory: InventoryService,
  ) {}

  async createProduct(
    tenantId: string,
    userId: string,
    cmd: CreateProductCommand,
  ): Promise<Replayed<{ product: MicroProduct; movementId: string | null }>> {
    const storage = await this.guard(tenantId, userId, 'stock.receive', Capability.RECEIVING);
    const out = await this.run(tenantId, userId, 'MICRO_CREATE_PRODUCT', cmd, async (m) => {
      const sku = (cmd.sku?.trim() || `P-${randomUUID().slice(0, 8)}`).toUpperCase();
      const barcode = cmd.barcode?.trim() || null;
      if ((await m.query(`SELECT 1 FROM products WHERE tenant_id = $1 AND sku = $2`, [tenantId, sku])).length) {
        throw AppException.conflict(`Product with SKU "${sku}" already exists`);
      }
      if (
        barcode &&
        (await m.query(`SELECT 1 FROM products WHERE tenant_id = $1 AND barcode = $2`, [tenantId, barcode])).length
      ) {
        throw AppException.conflict(`Product with barcode "${barcode}" already exists`);
      }
      const productId = randomUUID();
      await m.query(
        `INSERT INTO products (id, tenant_id, sku, name, barcode, unit, min_stock_level)
         VALUES ($1,$2,$3,$4,$5,$6::product_unit_enum,$7)`,
        [productId, tenantId, sku, cmd.name.trim(), barcode, cmd.unit ?? 'PIECE', cmd.lowStockThreshold ?? 0],
      );
      const movementId =
        cmd.openingBalance > 0
          ? await addStock(m, tenantId, userId, storage, productId, cmd.openingBalance, OPENING_BALANCE_REFERENCE, null)
          : null;
      return { productId, movementId };
    });
    return { product: await this.getProduct(tenantId, out.productId), movementId: out.movementId, replayed: out.replayed };
  }

  async receive(tenantId: string, userId: string, cmd: StockCommand) {
    const storage = await this.guard(tenantId, userId, 'stock.receive', Capability.RECEIVING);
    const out = await this.run(tenantId, userId, 'MICRO_RECEIVE', cmd, async (m) => {
      await assertProduct(m, tenantId, cmd.productId);
      const movementId = await addStock(m, tenantId, userId, storage, cmd.productId, cmd.quantity, null, cmd.note ?? null);
      return { productId: cmd.productId, movementId };
    });
    return { product: await this.getProduct(tenantId, cmd.productId), movementId: out.movementId, replayed: out.replayed };
  }

  async issue(tenantId: string, userId: string, cmd: StockCommand) {
    const storage = await this.guard(tenantId, userId, 'stock.write_off', Capability.INVENTORY_WRITE);
    const out = await this.run(tenantId, userId, 'MICRO_ISSUE', cmd, async (m) => {
      await assertProduct(m, tenantId, cmd.productId);
      const [item] = await m.query(
        `SELECT id FROM inventory_items
         WHERE tenant_id = $1 AND warehouse_id = $2 AND product_id = $3 AND cell_id = $4
           AND lot_number IS NULL AND serial_number IS NULL AND expiry_date IS NULL`,
        [tenantId, storage.warehouseId, cmd.productId, storage.cellId],
      );
      if (!item) throw AppException.unprocessable('Insufficient available stock. Available: 0');
      const movement = await this.inventory.move(
        tenantId,
        userId,
        {
          inventoryItemId: item.id,
          warehouseId: storage.warehouseId,
          fromCellId: storage.cellId,
          type: MovementType.OUTBOUND,
          quantity: cmd.quantity,
          notes: cmd.note,
        },
        m,
      );
      return { productId: cmd.productId, movementId: movement.id };
    });
    return { product: await this.getProduct(tenantId, cmd.productId), movementId: out.movementId, replayed: out.replayed };
  }

  async listProducts(
    tenantId: string,
    q: { search?: string; limit?: number; offset?: number } = {},
  ): Promise<{ items: MicroProduct[]; total: number }> {
    await this.organization.assertCapability(tenantId, Capability.INVENTORY_VIEW);
    const limit = Math.min(200, Math.max(1, q.limit ?? 50));
    const rows = await this.dataSource.query(
      `${BALANCE_SQL} ${q.search?.trim() ? `AND (p.name ILIKE $2 OR p.sku ILIKE $2 OR p.barcode ILIKE $2)` : 'AND $2::text IS NULL'}
       GROUP BY p.id ORDER BY p.name, p.id LIMIT $3 OFFSET $4`,
      [tenantId, q.search?.trim() ? `%${q.search.trim().replace(/[\\%_]/g, '\\$&')}%` : null, limit, q.offset ?? 0],
    );
    const [{ n }] = await this.dataSource.query(
      `SELECT count(*)::int AS n FROM products WHERE tenant_id = $1 AND is_active = true
         AND ($2::text IS NULL OR name ILIKE $2 OR sku ILIKE $2 OR barcode ILIKE $2)`,
      [tenantId, q.search?.trim() ? `%${q.search.trim().replace(/[\\%_]/g, '\\$&')}%` : null],
    );
    return { items: rows.map(toProduct), total: n };
  }

  async getProduct(tenantId: string, productId: string): Promise<MicroProduct> {
    const rows = await this.dataSource.query(`${BALANCE_SQL} AND p.id = $2 GROUP BY p.id`, [tenantId, productId]);
    if (!rows[0]) throw AppException.notFound('Product', productId);
    return toProduct(rows[0]);
  }

  async history(
    tenantId: string,
    q: { productId?: string; cursor?: string; limit?: number } = {},
  ): Promise<{ items: MicroMovement[]; nextCursor: string | null }> {
    await this.organization.assertCapability(tenantId, Capability.INVENTORY_VIEW);
    const limit = Math.min(100, Math.max(1, q.limit ?? 50));
    let cursor: { createdAt: string; id: string } | null = null;
    if (q.cursor) {
      try {
        cursor = decodeMovementCursor(q.cursor);
      } catch {
        throw AppException.unprocessable('Invalid history cursor');
      }
    }
    const rows: Row[] = await this.dataSource.query(
      `SELECT * FROM (
         SELECT mv.id, mv.type, mv.quantity, mv.reference, mv.notes, mv.performed_by,
                date_trunc('milliseconds', mv.created_at) AS ts,
                p.id AS product_id, p.name AS product_name, p.sku,
                NULLIF(trim(concat(u.first_name, ' ', u.last_name)), '') AS performed_by_name
         FROM inventory_movements mv
         JOIN products p ON p.id = mv.product_id AND p.tenant_id = mv.tenant_id
         LEFT JOIN users u ON u.id = mv.performed_by AND u.tenant_id = mv.tenant_id
         WHERE mv.tenant_id = $1 AND mv.status = 'COMPLETED'
           AND ($2::uuid IS NULL OR mv.product_id = $2)
       ) h
       WHERE ($3::timestamptz IS NULL OR (h.ts, h.id) < ($3::timestamptz, $4::uuid))
       ORDER BY h.ts DESC, h.id DESC LIMIT $5`,
      [tenantId, q.productId ?? null, cursor?.createdAt ?? null, cursor?.id ?? null, limit + 1],
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map(toMovement),
      nextCursor: rows.length > limit && last ? encodeMovementCursor({ id: last.id, createdAt: last.ts }) : null,
    };
  }

  async summary(tenantId: string) {
    await this.organization.assertCapability(tenantId, Capability.INVENTORY_VIEW);
    const rows = await this.dataSource.query(`${BALANCE_SQL} GROUP BY p.id`, [tenantId]);
    const products: MicroProduct[] = rows.map(toProduct);
    const [org] = await this.dataSource.query(`SELECT name FROM tenants WHERE id = $1`, [tenantId]);
    return {
      organizationName: org?.name ?? null,
      productCount: products.length,
      lowStockCount: products.filter((p) => p.status === 'LOW').length,
      outOfStockCount: products.filter((p) => p.status === 'OUT_OF_STOCK').length,
      recent: (await this.history(tenantId, { limit: 5 })).items,
    };
  }

  private async guard(
    tenantId: string,
    userId: string,
    permission: 'stock.receive' | 'stock.write_off',
    capability: Capability,
  ): Promise<DefaultStorage> {
    await this.organization.assertCapability(tenantId, capability);
    await assertStockPermission(this.dataSource, tenantId, userId, permission);
    const storage = await this.organization.provisionDefaultStorage(tenantId);
    if (!storage) throw AppException.unprocessable('These operations are available to MICRO organisations only');
    return storage;
  }

  private async run<T extends object>(
    tenantId: string,
    userId: string,
    type: string,
    cmd: { idempotencyKey: string } & object,
    effect: (m: EntityManager) => Promise<T>,
  ): Promise<Replayed<T>> {
    const { idempotencyKey, ...payload } = cmd;
    const res = await this.dataSource.transaction((m) =>
      claimAndApply(
        { query: (text, params) => m.query(text, params) },
        {
          tenantId,
          opId: idempotencyKey,
          deviceId: LEDGER_DEVICE,
          userId,
          type,
          occurredAt: new Date().toISOString(),
          hash: hashBody({ type, occurredAt: '', payload }),
        },
        () => effect(m),
      ),
    );
    if (res.outcome === 'APPLIED') return { ...(res.result as T), replayed: false };
    if (res.outcome === 'DUPLICATE') return { ...(res.result as T), replayed: true };
    if (res.outcome === 'REJECTED') {
      // The ledger keeps only code and message; restore the HTTP class the engine raised.
      const { code = 'UNPROCESSABLE_ENTITY', message = 'Command rejected' } = res.error ?? {};
      throw new AppException(code, message, REJECTED_STATUS[code] ?? HttpStatus.UNPROCESSABLE_ENTITY);
    }
    throw AppException.conflict('The same command is still being processed. Retry shortly.');
  }
}

const BALANCE_SQL = `
  SELECT p.id, p.sku, p.name, p.barcode, p.unit, p.min_stock_level, p.created_at,
         COALESCE(SUM(i.quantity), 0)::int AS quantity,
         COALESCE(SUM(i.reserved_quantity), 0)::int AS reserved
  FROM products p
  LEFT JOIN inventory_items i ON i.product_id = p.id AND i.tenant_id = p.tenant_id
  WHERE p.tenant_id = $1 AND p.is_active = true`;

async function assertProduct(m: EntityManager, tenantId: string, productId: string): Promise<void> {
  const rows = await m.query(`SELECT is_active FROM products WHERE id = $1 AND tenant_id = $2`, [productId, tenantId]);
  if (!rows[0]) throw AppException.notFound('Product', productId);
  if (!rows[0].is_active) throw AppException.unprocessable('Product is inactive');
}

/** One balance row per product in the default cell (no lot, serial or expiry) plus one INBOUND movement. */
async function addStock(
  m: EntityManager,
  tenantId: string,
  userId: string,
  storage: DefaultStorage,
  productId: string,
  quantity: number,
  reference: string | null,
  notes: string | null,
): Promise<string> {
  const [item] = await m.query(
    `INSERT INTO inventory_items (id, tenant_id, warehouse_id, product_id, cell_id, quantity, reserved_quantity)
     VALUES ($1,$2,$3,$4,$5,$6,0)
     ON CONFLICT (
       tenant_id, warehouse_id, product_id,
       COALESCE(cell_id, '00000000-0000-0000-0000-000000000000'::uuid),
       COALESCE(lot_number, ''), COALESCE(serial_number, ''), COALESCE(expiry_date, DATE '0001-01-01')
     ) DO UPDATE SET quantity = inventory_items.quantity + EXCLUDED.quantity
     RETURNING id`,
    [randomUUID(), tenantId, storage.warehouseId, productId, storage.cellId, quantity],
  );
  await m.query(`UPDATE cells SET is_occupied = true WHERE id = $1 AND tenant_id = $2`, [storage.cellId, tenantId]);
  const movementId = randomUUID();
  await m.query(
    `INSERT INTO inventory_movements (
       id, tenant_id, warehouse_id, product_id, inventory_item_id, to_cell_id,
       type, status, quantity, reference, notes, performed_by, completed_at
     ) VALUES ($1,$2,$3,$4,$5,$6,'INBOUND','COMPLETED',$7,$8,$9,$10,now())`,
    [movementId, tenantId, storage.warehouseId, productId, item.id, storage.cellId, quantity, reference, notes, userId],
  );
  return movementId;
}

function toProduct(r: Row): MicroProduct {
  const available = r.quantity - r.reserved;
  return {
    id: r.id,
    sku: r.sku,
    name: r.name,
    barcode: r.barcode,
    unit: r.unit,
    lowStockThreshold: r.min_stock_level,
    quantity: r.quantity,
    reserved: r.reserved,
    available,
    status: stockStatus(available, r.min_stock_level),
    createdAt: new Date(r.created_at).toISOString(),
  };
}

function toMovement(r: Row): MicroMovement {
  return {
    id: r.id,
    type: r.type,
    quantity: r.quantity,
    reason: r.notes,
    isOpeningBalance: r.reference === OPENING_BALANCE_REFERENCE,
    createdAt: new Date(r.ts).toISOString(),
    productId: r.product_id,
    productName: r.product_name,
    sku: r.sku,
    performedBy: r.performed_by,
    performedByName: r.performed_by_name,
  };
}
