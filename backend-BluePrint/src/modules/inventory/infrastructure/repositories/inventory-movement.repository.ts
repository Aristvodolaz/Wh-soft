import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  InventoryMovement,
  MovementStatus,
  MovementType,
} from '../../domain/entities/inventory-movement.entity';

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
    cursor?: { createdAt: string; id: string };
    limit: number;
  }): Promise<InventoryMovement[]> {
    const qb = this.repo
      .createQueryBuilder('m')
      .where('m.tenant_id = :tenantId', { tenantId: query.tenantId })
      .andWhere('m.warehouse_id = :warehouseId', { warehouseId: query.warehouseId })
      .andWhere('m.status = :status', { status: MovementStatus.COMPLETED });
    if (query.inventoryItemId) {
      qb.andWhere('m.inventory_item_id = :inventoryItemId', {
        inventoryItemId: query.inventoryItemId,
      });
    }
    if (query.type) qb.andWhere('m.type = :type', { type: query.type });
    if (query.cursor) {
      qb.andWhere('(m.created_at < :cursorAt OR (m.created_at = :cursorAt AND m.id < :cursorId))', {
        cursorAt: query.cursor.createdAt,
        cursorId: query.cursor.id,
      });
    }
    return qb
      .orderBy('m.created_at', 'DESC')
      .addOrderBy('m.id', 'DESC')
      .take(query.limit)
      .getMany();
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
