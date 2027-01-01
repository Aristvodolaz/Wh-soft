import { Column, Entity, JoinColumn, ManyToOne, VirtualColumn } from 'typeorm';
import { BaseEntity } from '../../../../shared/domain/entity.base';
import { Warehouse } from './warehouse.entity';
import { Zone } from './zone.entity';

@Entity('cells')
export class Cell extends BaseEntity {
  @Column({ name: 'warehouse_id', type: 'uuid' })
  warehouseId: string;

  @Column({ name: 'zone_id', type: 'uuid' })
  zoneId: string;

  @Column({ type: 'varchar', length: 50 })
  code: string;

  @Column({ type: 'varchar', length: 100, nullable: true, default: null })
  barcode: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true, default: null })
  aisle: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true, default: null })
  bay: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true, default: null })
  level: string | null;

  @Column({ type: 'varchar', length: 20, nullable: true, default: null })
  position: string | null;

  @Column({
    name: 'max_weight',
    type: 'numeric',
    precision: 10,
    scale: 2,
    nullable: true,
    default: null,
  })
  maxWeight: number | null;

  @Column({
    name: 'max_volume',
    type: 'numeric',
    precision: 10,
    scale: 2,
    nullable: true,
    default: null,
  })
  maxVolume: number | null;

  /** Inner size of the cell, cm. */
  @Column({ name: 'length_cm', type: 'numeric', precision: 8, scale: 1, nullable: true })
  lengthCm: number | null;

  @Column({ name: 'width_cm', type: 'numeric', precision: 8, scale: 1, nullable: true })
  widthCm: number | null;

  @Column({ name: 'height_cm', type: 'numeric', precision: 8, scale: 1, nullable: true })
  heightCm: number | null;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive: boolean;

  /** The stock is the only source: goods lie in the cell. The old column cells.is_occupied is neither read nor written. */
  @VirtualColumn({
    type: 'boolean',
    // Without SELECT in front: only a bare EXISTS lets PostgreSQL read the stock once for a whole zone.
    query: (cell) =>
      `EXISTS (SELECT 1 FROM inventory_items i
               WHERE i.cell_id = ${cell}.id AND i.tenant_id = ${cell}.tenant_id AND i.quantity > 0)`,
  })
  isOccupied: boolean;

  @ManyToOne(() => Zone, (zone) => zone.cells, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'zone_id' })
  zone?: Zone;

  @ManyToOne(() => Warehouse, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'warehouse_id' })
  warehouse?: Warehouse;
}
