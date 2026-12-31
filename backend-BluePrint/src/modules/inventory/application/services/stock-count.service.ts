import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { assertStockPermission } from '../../../../shared/authz/stock-permissions';
import { rowsOf } from '../../../../shared/database/rows-of';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { ruMessage } from '../../../../shared/exceptions/ru-message';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import {
  CreateStockCountDto,
  RecordStockCountDto,
  StockCountDetailsDto,
  StockCountDto,
  StockCountLineDto,
} from '../dto/stock-count.dto';
import { applyStockAdjustment } from './stock-adjust';
import { Sql } from './stock-move';

interface CountRef {
  tenantId: string;
  warehouseId: string;
  countId: string;
}

const HEAD_SQL = `
  SELECT s.id, s.warehouse_id AS "warehouseId", s.zone_id AS "zoneId", z.code AS "zoneCode", s.status,
         s.created_at AS "createdAt", NULLIF(concat_ws(' ', a.first_name, a.last_name), '') AS "createdBy",
         s.closed_at AS "closedAt", NULLIF(concat_ws(' ', b.first_name, b.last_name), '') AS "closedBy",
         t.lines, t.counted, t.discrepancies
  FROM stock_counts s
  LEFT JOIN zones z ON z.id = s.zone_id AND z.tenant_id = s.tenant_id
  LEFT JOIN users a ON a.id = s.created_by AND a.tenant_id = s.tenant_id
  LEFT JOIN users b ON b.id = s.closed_by AND b.tenant_id = s.tenant_id
  CROSS JOIN LATERAL (
    SELECT count(*)::int AS lines, count(l.counted_quantity)::int AS counted,
           (count(*) FILTER (WHERE l.counted_quantity <> l.expected_quantity))::int AS discrepancies
    FROM stock_count_lines l WHERE l.count_id = s.id AND l.tenant_id = s.tenant_id
  ) t
  WHERE s.tenant_id = $1 AND s.warehouse_id = $2`;

/**
 * Stock count sheet: snapshot → counted quantities → close. Counting changes no stock. Closing posts one
 * ADJUSTMENT per discrepancy, all or nothing, under the same rules as a single adjustment: the stock must
 * still be what the person saw, and may not fall below the reserve.
 */
@Injectable()
export class StockCountService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly scope: CommandScopeService,
  ) {}

  list(tenantId: string, warehouseId: string): Promise<StockCountDto[]> {
    // shortcut: the newest 100 sheets, add a cursor when a warehouse keeps more in daily use.
    return this.dataSource.query(`${HEAD_SQL} ORDER BY s.created_at DESC, s.id LIMIT 100`, [
      tenantId,
      warehouseId,
    ]);
  }

  async get(ref: CountRef): Promise<StockCountDetailsDto> {
    const [head] = (await this.dataSource.query(`${HEAD_SQL} AND s.id = $3`, [
      ref.tenantId,
      ref.warehouseId,
      ref.countId,
    ])) as StockCountDto[];
    if (!head) throw AppException.notFound('StockCount', ref.countId);
    const items: StockCountLineDto[] = await this.dataSource.query(
      `SELECT l.id, l.inventory_item_id AS "inventoryItemId", p.sku, p.name AS "productName", c.code AS "cellCode",
              i.lot_number AS "lotNumber", i.serial_number AS "serialNumber", i.expiry_date::text AS "expiryDate",
              l.expected_quantity AS "expectedQuantity", i.quantity AS "currentQuantity",
              l.counted_quantity AS "countedQuantity", l.counted_at AS "countedAt"
       FROM stock_count_lines l
       JOIN inventory_items i ON i.id = l.inventory_item_id AND i.tenant_id = l.tenant_id
       JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
       LEFT JOIN cells c ON c.id = l.cell_id AND c.tenant_id = l.tenant_id
       WHERE l.tenant_id = $1 AND l.count_id = $2
       ORDER BY c.code NULLS FIRST, p.sku, l.id`,
      [ref.tenantId, ref.countId],
    );
    return { ...head, items };
  }

  async create(
    tenantId: string,
    userId: string,
    dto: CreateStockCountDto,
  ): Promise<StockCountDetailsDto> {
    await assertStockPermission(this.dataSource, tenantId, userId, 'stock.adjust');
    await this.scope.assertCommand({ tenantId, warehouseId: dto.warehouseId, zoneId: dto.zoneId });
    await this.tx(async (sql) => {
      const created = await sql.query(
        `INSERT INTO stock_counts (id, tenant_id, warehouse_id, zone_id, created_by) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [dto.commandId, tenantId, dto.warehouseId, dto.zoneId ?? null, userId],
      );
      if (created.length === 0) return; // Repeated command: get() below returns the first sheet.
      const lines = await sql.query(
        `INSERT INTO stock_count_lines (tenant_id, count_id, inventory_item_id, cell_id, expected_quantity)
         SELECT i.tenant_id, $1, i.id, i.cell_id, i.quantity
         FROM inventory_items i LEFT JOIN cells c ON c.id = i.cell_id AND c.tenant_id = i.tenant_id
         WHERE i.tenant_id = $2 AND i.warehouse_id = $3 AND i.quantity > 0 AND ($4::uuid IS NULL OR c.zone_id = $4::uuid)
         RETURNING id`,
        [dto.commandId, tenantId, dto.warehouseId, dto.zoneId ?? null],
      );
      if (lines.length === 0) throw AppException.unprocessable('Нет остатков для пересчёта');
    });
    return this.get({ tenantId, warehouseId: dto.warehouseId, countId: dto.commandId });
  }

  async record(
    ref: CountRef,
    userId: string,
    entries: RecordStockCountDto['entries'],
  ): Promise<StockCountDetailsDto> {
    await assertStockPermission(this.dataSource, ref.tenantId, userId, 'stock.adjust');
    await this.tx(async (sql) => {
      await this.lockOpen(sql, ref);
      for (const entry of entries) {
        const [line] = (await sql.query(
          `SELECT i.quantity, i.serial_number, p.sku FROM stock_count_lines l
           JOIN inventory_items i ON i.id = l.inventory_item_id AND i.tenant_id = l.tenant_id
           JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
           WHERE l.id = $1 AND l.count_id = $2 AND l.tenant_id = $3`,
          [entry.lineId, ref.countId, ref.tenantId],
        )) as Array<{ quantity: number; serial_number: string | null; sku: string }>;
        if (!line) throw AppException.notFound('StockCountLine', entry.lineId);
        if (Number(line.quantity) !== entry.expectedQuantity) {
          throw AppException.conflict(
            `${line.sku}: остаток изменился, в системе уже ${line.quantity}. Пересчитайте позицию заново`,
          );
        }
        if (line.serial_number && entry.countedQuantity > 1) {
          throw AppException.unprocessable(
            'Серийный товар считается штуками: количество не больше 1',
          );
        }
        await sql.query(
          `UPDATE stock_count_lines
           SET expected_quantity = $3, counted_quantity = $4, counted_by = $5, counted_at = now()
           WHERE id = $1 AND tenant_id = $2`,
          [entry.lineId, ref.tenantId, entry.expectedQuantity, entry.countedQuantity, userId],
        );
      }
    });
    return this.get(ref);
  }

  async close(ref: CountRef, userId: string): Promise<StockCountDetailsDto> {
    await assertStockPermission(this.dataSource, ref.tenantId, userId, 'stock.adjust');
    await this.tx(async (sql) => {
      if ((await this.lock(sql, ref)) === 'CLOSED') return; // Repeated command: nothing is posted again.
      await this.lockOpen(sql, ref);
      const lines = (await sql.query(
        `SELECT l.inventory_item_id, l.expected_quantity, l.counted_quantity, p.sku, c.code
         FROM stock_count_lines l
         JOIN inventory_items i ON i.id = l.inventory_item_id AND i.tenant_id = l.tenant_id
         JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
         LEFT JOIN cells c ON c.id = i.cell_id AND c.tenant_id = i.tenant_id
         WHERE l.tenant_id = $1 AND l.count_id = $2 ORDER BY i.id FOR UPDATE OF i`,
        [ref.tenantId, ref.countId],
      )) as Array<{
        inventory_item_id: string;
        expected_quantity: number;
        counted_quantity: number | null;
        sku: string;
        code: string | null;
      }>;
      const missing = lines.filter((line) => line.counted_quantity === null).length;
      if (missing > 0) throw AppException.unprocessable(`Не пересчитано позиций: ${missing}`);
      for (const line of lines) {
        if (line.counted_quantity === line.expected_quantity) continue;
        try {
          await applyStockAdjustment(sql, {
            tenantId: ref.tenantId,
            warehouseId: ref.warehouseId,
            inventoryItemId: line.inventory_item_id,
            expectedQuantity: line.expected_quantity,
            actualQuantity: line.counted_quantity as number,
            reason: `STOCK_COUNT:${ref.countId}`,
            performedBy: userId,
          });
        } catch (error) {
          if (!(error instanceof AppException)) throw error;
          const where = `${line.sku}${line.code ? ` в ячейке ${line.code}` : ''}`;
          throw new AppException(
            error.code,
            `${where}: ${ruMessage(error.message)}`,
            error.getStatus(),
          );
        }
      }
      await sql.query(
        `UPDATE stock_counts SET status = 'CLOSED', closed_by = $3, closed_at = now() WHERE id = $1 AND tenant_id = $2`,
        [ref.countId, ref.tenantId, userId],
      );
    });
    return this.get(ref);
  }

  async cancel(ref: CountRef, userId: string): Promise<StockCountDetailsDto> {
    await assertStockPermission(this.dataSource, ref.tenantId, userId, 'stock.adjust');
    await this.tx(async (sql) => {
      await this.lockOpen(sql, ref);
      await sql.query(
        `UPDATE stock_counts SET status = 'CANCELLED', closed_by = $3, closed_at = now() WHERE id = $1 AND tenant_id = $2`,
        [ref.countId, ref.tenantId, userId],
      );
    });
    return this.get(ref);
  }

  private async lock(sql: Sql, ref: CountRef): Promise<string> {
    const [sheet] = (await sql.query(
      `SELECT status FROM stock_counts WHERE id = $1 AND tenant_id = $2 AND warehouse_id = $3 FOR UPDATE`,
      [ref.countId, ref.tenantId, ref.warehouseId],
    )) as Array<{ status: string }>;
    if (!sheet) throw AppException.notFound('StockCount', ref.countId);
    return sheet.status;
  }

  private async lockOpen(sql: Sql, ref: CountRef): Promise<void> {
    if ((await this.lock(sql, ref)) !== 'OPEN')
      throw AppException.unprocessable('Ведомость уже закрыта');
  }

  private tx<T>(work: (sql: Sql) => Promise<T>): Promise<T> {
    return this.dataSource.transaction((manager) =>
      work({ query: async (text, params) => rowsOf(await manager.query(text, params)) }),
    );
  }
}
