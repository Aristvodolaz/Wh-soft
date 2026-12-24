import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

export interface CellMapRow {
  cell_id: string;
  cell_code: string;
  zone_id: string;
  zone_code: string;
  is_active: boolean;
  item_count: number | string;
  total_quantity: number | string;
  product_count: number | string;
}

export type CellMapStatus = 'EMPTY' | 'OCCUPIED' | 'INACTIVE';

export interface CellMapItem {
  cellId: string;
  cellCode: string;
  zoneId: string;
  zoneCode: string;
  status: CellMapStatus;
  /** Status is also written as text, so colour is never the only signal. */
  statusLabel: string;
  itemCount: number;
  productCount: number;
  totalQuantity: number;
}

const STATUS_LABEL: Record<CellMapStatus, string> = {
  EMPTY: 'Свободна',
  OCCUPIED: 'Занята',
  INACTIVE: 'Неактивна',
};

/** Pure mapping of one aggregated row. An inactive cell stays inactive even when it still holds stock. */
export function toCellMapItem(row: CellMapRow): CellMapItem {
  const totalQuantity = Number(row.total_quantity);
  const status: CellMapStatus = !row.is_active ? 'INACTIVE' : totalQuantity > 0 ? 'OCCUPIED' : 'EMPTY';
  return {
    cellId: row.cell_id,
    cellCode: row.cell_code,
    zoneId: row.zone_id,
    zoneCode: row.zone_code,
    status,
    statusLabel: STATUS_LABEL[status],
    itemCount: Number(row.item_count),
    productCount: Number(row.product_count),
    totalQuantity,
  };
}

/** Read-only occupancy of every cell in a warehouse, computed on request from current stock. */
@Injectable()
export class CellMapService {
  constructor(private readonly dataSource: DataSource) {}

  async cellMap(tenantId: string, warehouseId: string): Promise<CellMapItem[]> {
    const rows: CellMapRow[] = await this.dataSource.query(
      `SELECT c.id AS cell_id, c.code AS cell_code, z.id AS zone_id, z.code AS zone_code, c.is_active,
              COUNT(i.id) AS item_count,
              COALESCE(SUM(i.quantity), 0) AS total_quantity,
              COUNT(DISTINCT i.product_id) AS product_count
       FROM cells c
       JOIN zones z ON z.id = c.zone_id AND z.tenant_id = c.tenant_id
       LEFT JOIN inventory_items i
         ON i.cell_id = c.id AND i.tenant_id = c.tenant_id AND i.quantity > 0
       WHERE c.tenant_id = $1 AND c.warehouse_id = $2
       GROUP BY c.id, z.id
       ORDER BY z.code, c.code`,
      [tenantId, warehouseId],
    );
    return rows.map(toCellMapItem);
  }
}
