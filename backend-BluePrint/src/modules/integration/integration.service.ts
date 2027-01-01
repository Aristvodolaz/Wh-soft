import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AppException } from '../../shared/exceptions/app.exception';
import { OrderType } from '../orders/domain/entities/order.entity';
import { OrdersService } from '../orders/application/services/orders.service';
import {
  IntegrationOrderDto,
  IntegrationProductDto,
  OrderFeedQueryDto,
  StockQueryDto,
} from './integration.dto';

/**
 * An order changed by a transaction that has not committed yet must not be skipped by the feed. `updated_at` is the
 * start of the transaction (trigger), so the feed ends before the oldest open one. Asked before the orders are read:
 * what has committed in between is visible to them. The five seconds cover a transaction that is just starting.
 */
const FEED_END = `SELECT LEAST(now() - interval '5 seconds', min(xact_start))::text AS until
  FROM pg_stat_activity WHERE datname = current_database()`;

const ORDER_FIELDS = `o.order_number AS number, w.code AS warehouse, o.type, o.status, o.shipped_at AS "shippedAt", o.updated_at AS "updatedAt",
  (SELECT COALESCE(jsonb_agg(jsonb_build_object('sku', p.sku, 'requested', i.requested_quantity, 'picked', i.picked_quantity,
       'shipped', (SELECT COALESCE(SUM(k.shipped_quantity), 0) FROM order_picks k WHERE k.tenant_id = o.tenant_id AND k.order_id = o.id AND k.order_item_id = i.id),
       'received', (SELECT COALESCE(SUM(r.accepted), 0) FROM inbound_receipts r WHERE r.tenant_id = o.tenant_id AND r.order_item_id = i.id)) ORDER BY p.sku, i.id), '[]')
     FROM order_items i JOIN products p ON p.id = i.product_id WHERE i.order_id = o.id) AS items`;

@Injectable()
export class IntegrationService {
  constructor(
    private readonly db: DataSource,
    private readonly orders: OrdersService,
  ) {}

  /** Creates or updates by SKU, all or nothing. A field that is not sent keeps its value. */
  async upsertProducts(tenantId: string, items: IntegrationProductDto[]) {
    const bySku = new Map(items.map((p) => [p.sku.trim().toUpperCase(), p]));
    if (bySku.size !== items.length)
      throw AppException.unprocessable('A SKU appears twice in the request');
    const data = [...bySku].map(([sku, p]) => ({ ...p, sku }));
    const units = data.filter((d) => d.unit);
    try {
      const rows: { inserted: boolean }[] = await this.db.transaction(async (m) => {
        // Only the products whose unit changes are locked: a lock on all would stop new order lines for them.
        // With both locks a receipt in progress is waited for, and a new one waits.
        const changed: { id: string }[] = await m.query(
          `SELECT p.id FROM products p JOIN jsonb_to_recordset($2::jsonb) AS d(sku text, unit text) ON d.sku = p.sku
            WHERE p.tenant_id = $1 AND p.unit::text <> d.unit ORDER BY p.sku FOR UPDATE OF p`,
          [tenantId, JSON.stringify(units)],
        );
        const stock: { sku: string; quantity: string }[] = await m.query(
          `SELECT p.sku, i.quantity FROM inventory_items i JOIN products p ON p.id = i.product_id
            WHERE i.tenant_id = $1 AND i.product_id = ANY($2::uuid[]) ORDER BY i.id FOR SHARE OF i`,
          [tenantId, changed.map((c) => c.id)],
        );
        const held = stock.find((i) => Number(i.quantity) > 0);
        if (held)
          throw AppException.conflict(
            `The unit of "${held.sku}" cannot change while the product is in stock`,
          );
        return m.query(
          `INSERT INTO products AS p (tenant_id, sku, name, barcode, unit, weight, volume)
         SELECT $1, d.sku, d.name, d.barcode, COALESCE(d.unit, 'PIECE')::product_unit_enum, d.weight, d.volume
           FROM jsonb_to_recordset($2::jsonb) AS d(sku text, name text, barcode text, unit text, weight numeric, volume numeric)
          ORDER BY d.sku
         ON CONFLICT (tenant_id, sku) DO UPDATE SET
           name = EXCLUDED.name,
           barcode = COALESCE(EXCLUDED.barcode, p.barcode),
           unit = CASE WHEN EXCLUDED.sku = ANY($3::text[]) THEN EXCLUDED.unit ELSE p.unit END,
           weight = COALESCE(EXCLUDED.weight, p.weight),
           volume = COALESCE(EXCLUDED.volume, p.volume),
           updated_at = now()
         RETURNING (xmax = 0) AS inserted`,
          [tenantId, JSON.stringify(data), units.map((d) => d.sku)],
        );
      });
      const created = rows.filter((r) => r.inserted).length;
      return { created, updated: rows.length - created };
    } catch (err) {
      if ((err as { code?: string }).code === '23505')
        throw AppException.conflict('A barcode already belongs to another product');
      throw err;
    }
  }

  async stock(tenantId: string, q: StockQueryDto) {
    const limit = q.limit ?? 500;
    const warehouse = q.warehouse ? await this.warehouse(tenantId, q.warehouse) : null;
    const rows: { sku: string }[] = await this.db.query(
      `SELECT p.sku, w.code AS warehouse, sum(i.quantity)::float8 AS quantity, sum(i.reserved_quantity)::float8 AS reserved,
              sum(i.quantity - i.reserved_quantity)::float8 AS available
         FROM inventory_items i JOIN products p ON p.id = i.product_id JOIN warehouses w ON w.id = i.warehouse_id
        WHERE i.tenant_id = $1 AND ($2::uuid IS NULL OR i.warehouse_id = $2)
          AND p.id IN (SELECT x.id FROM products x
                        WHERE x.tenant_id = $1 AND x.sku COLLATE "C" > $3
                          AND EXISTS (SELECT 1 FROM inventory_items s WHERE s.product_id = x.id AND s.tenant_id = $1
                                        AND ($2::uuid IS NULL OR s.warehouse_id = $2))
                        ORDER BY x.sku COLLATE "C" LIMIT $4)
        GROUP BY p.sku, w.code ORDER BY p.sku COLLATE "C", w.code`,
      [tenantId, warehouse, q.after ?? '', limit],
    );
    const skus = new Set(rows.map((r) => r.sku));
    return { items: rows, next: skus.size === limit ? rows[rows.length - 1].sku : null };
  }

  /** Idempotent by number. The same number with other contents is a conflict, never a second order. */
  async createOrder(tenantId: string, dto: IntegrationOrderDto) {
    const number = dto.number.toUpperCase();
    const warehouseId = await this.warehouse(tenantId, dto.warehouse);
    const lines = new Map<string, number>();
    for (const line of dto.items) {
      const sku = line.sku.trim().toUpperCase();
      if (lines.has(sku))
        throw AppException.unprocessable(`SKU "${sku}" appears twice in the order`);
      lines.set(sku, line.quantity);
    }
    const repeated = async () => {
      const [found] = await this.db.query(
        `SELECT ${ORDER_FIELDS} FROM orders o JOIN warehouses w ON w.id = o.warehouse_id WHERE o.tenant_id = $1 AND o.order_number = $2`,
        [tenantId, number],
      );
      if (!found) return null;
      // An employee may have split or repeated a line, so goods are compared by their totals.
      const left = new Map(lines);
      for (const i of found.items as { sku: string; requested: number }[])
        left.set(i.sku, (left.get(i.sku) ?? 0) - Number(i.requested));
      const same =
        found.warehouse === dto.warehouse.toUpperCase() &&
        found.type === dto.type &&
        [...left.values()].every((quantity) => quantity === 0);
      if (!same)
        throw AppException.conflict(`Order "${number}" already exists with other contents`);
      return { created: false, order: found };
    };

    const before = await repeated();
    if (before) return before;
    const products: { id: string; sku: string }[] = await this.db.query(
      `SELECT id, sku FROM products WHERE tenant_id = $1 AND sku = ANY($2::text[]) AND is_active`,
      [tenantId, [...lines.keys()]],
    );
    const missing = [...lines.keys()].filter((sku) => !products.some((p) => p.sku === sku));
    if (missing.length)
      throw AppException.unprocessable(
        `Unknown or inactive SKU: ${missing.slice(0, 20).join(', ')}`,
      );
    try {
      await this.orders.createOrder(tenantId, null, {
        warehouseId,
        orderNumber: number,
        type: dto.type as OrderType,
        customerName: dto.customerName,
        expectedAt: dto.expectedAt,
        notes: dto.notes,
        items: products.map((p) => ({
          productId: p.id,
          requestedQuantity: lines.get(p.sku) as number,
        })),
      });
    } catch (err) {
      // The same request ran at the same moment and won.
      const winner = await repeated();
      if (winner) return winner;
      throw err;
    }
    return { created: true, order: await this.order(tenantId, number) };
  }

  async order(tenantId: string, number: string) {
    const [found] = await this.db.query(
      `SELECT ${ORDER_FIELDS} FROM orders o JOIN warehouses w ON w.id = o.warehouse_id WHERE o.tenant_id = $1 AND o.order_number = $2`,
      [tenantId, number.toUpperCase()],
    );
    if (!found) throw AppException.notFound('Order', number);
    return found;
  }

  /** Orders in the order of their last change: the external system polls with the returned cursor. */
  async orderFeed(tenantId: string, q: OrderFeedQueryDto) {
    const limit = q.limit ?? 100;
    const [at, id] = this.cursor(q.cursor);
    const [{ until }] = await this.db.query(FEED_END);
    const rows: { cursor: string }[] = await this.db.query(
      `SELECT ${ORDER_FIELDS}, o.updated_at::text || '|' || o.id AS cursor
         FROM orders o JOIN warehouses w ON w.id = o.warehouse_id
        WHERE o.tenant_id = $1 AND (o.updated_at, o.id) > ($2::timestamptz, $3::uuid)
          AND o.updated_at < $5::timestamptz
        ORDER BY o.updated_at, o.id LIMIT $4`,
      [tenantId, at, id, limit, until],
    );
    const last = rows[rows.length - 1]?.cursor;
    return {
      items: rows.map(({ cursor: _cursor, ...order }) => order),
      nextCursor: last ? Buffer.from(last).toString('base64url') : (q.cursor ?? null),
      hasMore: rows.length === limit,
    };
  }

  private cursor(raw?: string): [string, string] {
    if (!raw) return ['-infinity', '00000000-0000-0000-0000-000000000000'];
    const [at, id] = Buffer.from(raw, 'base64url').toString().split('|');
    if (
      !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(\.\d+)?[+-]\d\d(:\d\d)?$/.test(at) ||
      !/^[0-9a-f-]{36}$/.test(id ?? '')
    ) {
      throw AppException.unprocessable('Invalid cursor');
    }
    return [at, id];
  }

  private async warehouse(tenantId: string, code: string): Promise<string> {
    const [row] = await this.db.query(
      `SELECT id FROM warehouses WHERE tenant_id = $1 AND code = $2 AND is_active`,
      [tenantId, code.toUpperCase()],
    );
    if (!row) throw AppException.notFound('Warehouse', code);
    return row.id;
  }
}
