import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ZoneType } from '../../domain/entities/zone.entity';
import { Zone } from '../../domain/entities/zone.entity';

@Injectable()
export class ZoneRepository {
  constructor(
    @InjectRepository(Zone)
    private readonly repo: Repository<Zone>,
  ) {}

  async findAllByWarehouse(warehouseId: string, tenantId: string): Promise<Zone[]> {
    return this.repo.find({
      where: { warehouseId, tenantId, isActive: true },
      order: { name: 'ASC' },
    });
  }

  async findById(id: string, tenantId: string): Promise<Zone | null> {
    return this.repo.findOne({ where: { id, tenantId } });
  }

  async findByIdAndWarehouse(
    id: string,
    warehouseId: string,
    tenantId: string,
  ): Promise<Zone | null> {
    return this.repo.findOne({ where: { id, warehouseId, tenantId } });
  }

  async findByCode(code: string, warehouseId: string, tenantId: string): Promise<Zone | null> {
    return this.repo.findOne({ where: { code: code.toUpperCase(), warehouseId, tenantId } });
  }

  async findByType(type: ZoneType, warehouseId: string, tenantId: string): Promise<Zone[]> {
    return this.repo.find({ where: { type, warehouseId, tenantId, isActive: true } });
  }

  async save(zone: Zone): Promise<Zone> {
    return this.repo.save(zone);
  }

  /** The cell locks make a concurrent placement wait: it goes either before the check or after the change. */
  async changeTypeIfEmpty(id: string, tenantId: string, type: ZoneType): Promise<boolean> {
    return this.repo.manager.transaction(async (manager) => {
      await manager.query(
        `SELECT id FROM cells WHERE zone_id = $1 AND tenant_id = $2 ORDER BY id FOR NO KEY UPDATE`,
        [id, tenantId],
      );
      const stock: unknown[] = await manager.query(
        `SELECT 1 FROM inventory_items i JOIN cells c ON c.id = i.cell_id
         WHERE c.zone_id = $1 AND i.tenant_id = $2 AND i.quantity > 0 LIMIT 1`,
        [id, tenantId],
      );
      if (stock.length) return false;
      await manager.query(`UPDATE zones SET type = $3 WHERE id = $1 AND tenant_id = $2`, [
        id,
        tenantId,
        type,
      ]);
      return true;
    });
  }

  /**
   * Deletes the zone with its cells unless anything refers to them: history would lose its cell (SET NULL).
   * The locks make a concurrent movement, task or new cell wait, and then fail on its foreign key.
   */
  async deleteUnused(
    id: string,
    warehouseId: string,
    tenantId: string,
  ): Promise<'deleted' | 'used' | 'missing'> {
    return this.repo.manager.transaction(async (manager) => {
      const zone: unknown[] = await manager.query(
        `SELECT id FROM zones WHERE id = $1 AND warehouse_id = $2 AND tenant_id = $3 FOR UPDATE`,
        [id, warehouseId, tenantId],
      );
      if (!zone.length) return 'missing';
      await manager.query(`SELECT id FROM cells WHERE zone_id = $1 ORDER BY id FOR UPDATE`, [id]);
      const [{ used }]: Array<{ used: boolean }> = await manager.query(
        `WITH c AS MATERIALIZED (SELECT id FROM cells WHERE zone_id = $1)
         SELECT EXISTS (SELECT 1 FROM stock_counts WHERE zone_id = $1)
             OR EXISTS (SELECT 1 FROM c JOIN inventory_items x ON x.cell_id = c.id)
             OR EXISTS (SELECT 1 FROM c JOIN inventory_movements x ON x.from_cell_id = c.id)
             OR EXISTS (SELECT 1 FROM c JOIN inventory_movements x ON x.to_cell_id = c.id)
             OR EXISTS (SELECT 1 FROM c JOIN tasks x ON x.from_cell_id = c.id)
             OR EXISTS (SELECT 1 FROM c JOIN tasks x ON x.to_cell_id = c.id)
             OR EXISTS (SELECT 1 FROM c JOIN order_picks x ON x.cell_id = c.id)
             OR EXISTS (SELECT 1 FROM c JOIN stock_count_lines x ON x.cell_id = c.id) AS used`,
        [id],
      );
      if (used) return 'used';
      await manager.query(`DELETE FROM cells WHERE zone_id = $1`, [id]);
      await manager.query(`DELETE FROM zones WHERE id = $1`, [id]);
      return 'deleted';
    });
  }

  async existsByCode(
    code: string,
    warehouseId: string,
    tenantId: string,
    excludeId?: string,
  ): Promise<boolean> {
    const qb = this.repo
      .createQueryBuilder('z')
      .where('z.code = :code AND z.warehouse_id = :warehouseId AND z.tenant_id = :tenantId', {
        code: code.toUpperCase(),
        warehouseId,
        tenantId,
      });
    if (excludeId) qb.andWhere('z.id != :excludeId', { excludeId });
    return (await qb.getCount()) > 0;
  }
}
