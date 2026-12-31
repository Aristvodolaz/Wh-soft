import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * The database itself refuses a write that puts goods into a cell beyond its weight or volume, whichever code
 * path made it. Taking goods out of an overloaded cell stays possible.
 * A stock count records what already lies in the cell, so `applyStockAdjustment` sets app.stock_count around it.
 * SQLSTATE IV002 becomes 422 in `http-exception.filter.ts`.
 */
export class CellCapacityGuard1710000000090 implements MigrationInterface {
  name = 'CellCapacityGuard1710000000090';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION enforce_cell_capacity() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        cell record;
        load record;
      BEGIN
        IF NEW.cell_id IS NULL OR NEW.quantity <= 0 OR current_setting('app.stock_count', true) = 'on' THEN
          RETURN NULL;
        END IF;
        IF TG_OP = 'UPDATE' AND NEW.cell_id IS NOT DISTINCT FROM OLD.cell_id
           AND NEW.product_id = OLD.product_id AND NEW.quantity <= OLD.quantity THEN
          RETURN NULL;
        END IF;
        PERFORM 1 FROM cells WHERE id = NEW.cell_id AND (max_weight IS NOT NULL OR max_volume IS NOT NULL);
        IF NOT FOUND THEN RETURN NULL; END IF;
        -- Two writers into one cell must see each other's goods. NO KEY: the foreign key check of each insert
        -- already holds KEY SHARE on the cell, so a plain FOR UPDATE would deadlock them.
        SELECT max_weight, max_volume INTO cell FROM cells WHERE id = NEW.cell_id FOR NO KEY UPDATE;
        SELECT SUM(i.quantity * COALESCE(p.weight, 0)) AS weight, SUM(i.quantity * COALESCE(p.volume, 0)) AS volume
          INTO load
          FROM inventory_items i JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
         WHERE i.cell_id = NEW.cell_id AND i.quantity > 0;
        IF load.weight > cell.max_weight THEN
          RAISE EXCEPTION 'Destination cell weight capacity exceeded' USING ERRCODE = 'IV002';
        END IF;
        IF load.volume > cell.max_volume THEN
          RAISE EXCEPTION 'Destination cell volume capacity exceeded' USING ERRCODE = 'IV002';
        END IF;
        RETURN NULL;
      END $$`);
    await queryRunner.query(`
      CREATE TRIGGER trg_cell_capacity AFTER INSERT OR UPDATE OF quantity, cell_id, product_id ON inventory_items
      FOR EACH ROW EXECUTE FUNCTION enforce_cell_capacity()`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TRIGGER IF EXISTS trg_cell_capacity ON inventory_items`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS enforce_cell_capacity()`);
  }
}
