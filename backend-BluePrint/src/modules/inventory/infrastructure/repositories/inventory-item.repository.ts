import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, IsNull, Repository } from 'typeorm';
import { ListQuery } from '../../application/services/movement-page';
import { InventoryItem } from '../../domain/entities/inventory-item.entity';
import { limitToListPage } from './list-page.sql';

@Injectable()
export class InventoryItemRepository {
  constructor(
    @InjectRepository(InventoryItem)
    private readonly repo: Repository<InventoryItem>,
    private readonly dataSource: DataSource,
  ) {}

  async findPage(
    warehouseId: string,
    tenantId: string,
    query: ListQuery,
  ): Promise<InventoryItem[]> {
    const qb = this.repo
      .createQueryBuilder('item')
      .leftJoinAndSelect('item.product', 'product')
      .leftJoinAndSelect('item.cell', 'cell')
      .where('item.warehouse_id = :warehouseId AND item.tenant_id = :tenantId', {
        warehouseId,
        tenantId,
      });
    return limitToListPage(qb, query, [
      'product.sku',
      'product.name',
      'item.lot_number',
      'item.serial_number',
      'cell.code',
    ]).getMany();
  }

  async findById(id: string, tenantId: string): Promise<InventoryItem | null> {
    return this.repo.findOne({ where: { id, tenantId }, relations: ['product', 'cell'] });
  }

  async findByProductAndWarehouse(
    productId: string,
    warehouseId: string,
    tenantId: string,
  ): Promise<InventoryItem[]> {
    return this.repo.find({
      where: { productId, warehouseId, tenantId },
      relations: ['cell'],
      order: { expiryDate: 'ASC' }, // FEFO ordering by default
    });
  }

  async findByCell(cellId: string, tenantId: string): Promise<InventoryItem[]> {
    return this.repo.find({
      where: { cellId, tenantId },
      relations: ['product'],
    });
  }

  /** Find items with stock at or below reorder point (join products for threshold). */
  async findLowStock(warehouseId: string, tenantId: string): Promise<InventoryItem[]> {
    return this.dataSource
      .createQueryBuilder(InventoryItem, 'item')
      .innerJoinAndSelect('item.product', 'product')
      .where('item.warehouse_id = :warehouseId AND item.tenant_id = :tenantId', {
        warehouseId,
        tenantId,
      })
      .andWhere('item.quantity <= product.reorder_point')
      .getMany();
  }

  /** Unlocated items (received but not yet put-away). */
  async findUnlocated(warehouseId: string, tenantId: string): Promise<InventoryItem[]> {
    return this.repo.find({
      where: { warehouseId, tenantId, cellId: IsNull() },
      relations: ['product'],
    });
  }

  async save(item: InventoryItem): Promise<InventoryItem> {
    return this.repo.save(item);
  }

  async saveMany(items: InventoryItem[]): Promise<InventoryItem[]> {
    return this.repo.save(items);
  }
}
