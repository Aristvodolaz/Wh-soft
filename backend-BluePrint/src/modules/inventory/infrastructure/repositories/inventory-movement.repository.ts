import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  InventoryMovement,
  MovementStatus,
  MovementType,
} from '../../domain/entities/inventory-movement.entity';
import { encodeMovementCursor } from '../../application/services/movement-page';
import { limitToListPage } from './list-page.sql';

export type MovementRow = InventoryMovement & { performerName?: string | null };

@Injectable()
export class InventoryMovementRepository {
  constructor(
    @InjectRepository(InventoryMovement)
    private readonly repo: Repository<InventoryMovement>,
  ) {}

  async findPage(query: {
    tenantId: string;
    warehouseId: string;
    inventoryItemId?: string;
    type?: MovementType;
    productId?: string;
    performedBy?: string;
    zoneId?: string;
    startUtc?: string;
    endUtc?: string;
    cursor?: { createdAt: string; id: string };
    limit: number;
  }): Promise<MovementRow[]> {
    const qb = this.repo
      .createQueryBuilder('m')
      .leftJoin('m.product', 'product')
      .leftJoin('m.inventoryItem', 'item')
      .leftJoin('m.fromCell', 'fromCell')
      .leftJoin('m.toCell', 'toCell')
      // Only what the list shows: building four whole entities per row was most of the request.
      .addSelect(['product.id', 'product.sku', 'product.name'])
      .addSelect(['item.id', 'item.lotNumber', 'item.serialNumber', 'item.expiryDate'])
      .addSelect(['fromCell.id', 'fromCell.code', 'toCell.id', 'toCell.code'])
      .where('m.tenant_id = :tenantId', { tenantId: query.tenantId })
      .andWhere('m.warehouse_id = :warehouseId', { warehouseId: query.warehouseId })
      .andWhere('m.status = :status', { status: MovementStatus.COMPLETED });
    if (query.inventoryItemId) {
      qb.andWhere('m.inventory_item_id = :inventoryItemId', {
        inventoryItemId: query.inventoryItemId,
      });
    }
    if (query.type) qb.andWhere('m.type = :type', { type: query.type });
    if (query.productId) qb.andWhere('m.product_id = :productId', { productId: query.productId });
    if (query.performedBy)
      qb.andWhere('m.performed_by = :performedBy', { performedBy: query.performedBy });
    if (query.zoneId) {
      qb.andWhere('(fromCell.zone_id = :zoneId OR toCell.zone_id = :zoneId)', {
        zoneId: query.zoneId,
      });
    }
    if (query.startUtc) qb.andWhere('m.created_at >= :startUtc', { startUtc: query.startUtc });
    if (query.endUtc) qb.andWhere('m.created_at < :endUtc', { endUtc: query.endUtc });
    // The same moment as in the cursor of limitToListPage, on the bare column: with row-level security only this form
    // is checked inside the index (migration 250), the other one reads every newer row of the journal.
    if (query.cursor)
      qb.andWhere(`m.created_at < CAST(:before AS timestamptz) + interval '1 millisecond'`, {
        before: query.cursor.createdAt,
      });
    // The caller already asks for one extra row; limitToListPage adds that row itself.
    const rows: MovementRow[] = await limitToListPage(qb, {
      limit: query.limit - 1,
      cursor: query.cursor && encodeMovementCursor(query.cursor),
    }).getMany();
    const people = [...new Set(rows.map((row) => row.performedBy).filter(Boolean))];
    if (people.length > 0) {
      const names: Array<{ id: string; name: string }> = await this.repo.query(
        `SELECT id, concat_ws(' ', first_name, last_name) AS name FROM users WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
        [query.tenantId, people],
      );
      const byId = new Map(names.map((person) => [person.id, person.name]));
      for (const row of rows) row.performerName = byId.get(row.performedBy ?? '') || null;
    }
    return rows;
  }

  async findByWarehouse(
    warehouseId: string,
    tenantId: string,
    limit = 100,
  ): Promise<InventoryMovement[]> {
    return this.repo.find({
      where: { warehouseId, tenantId },
      relations: ['product'],
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  async findByInventoryItem(
    inventoryItemId: string,
    tenantId: string,
  ): Promise<InventoryMovement[]> {
    return this.repo.find({
      where: { inventoryItemId, tenantId },
      order: { createdAt: 'DESC' },
    });
  }

  async findByPerformedBy(
    performedBy: string,
    tenantId: string,
    limit = 50,
  ): Promise<InventoryMovement[]> {
    return this.repo.find({
      where: { performedBy, tenantId },
      relations: ['product'],
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  async findByType(
    type: MovementType,
    warehouseId: string,
    tenantId: string,
  ): Promise<InventoryMovement[]> {
    return this.repo.find({
      where: { type, warehouseId, tenantId },
      order: { createdAt: 'DESC' },
    });
  }

  async findPending(warehouseId: string, tenantId: string): Promise<InventoryMovement[]> {
    return this.repo.find({
      where: { warehouseId, tenantId, status: MovementStatus.PENDING },
      order: { createdAt: 'ASC' },
    });
  }

  async save(movement: InventoryMovement): Promise<InventoryMovement> {
    return this.repo.save(movement);
  }
}
