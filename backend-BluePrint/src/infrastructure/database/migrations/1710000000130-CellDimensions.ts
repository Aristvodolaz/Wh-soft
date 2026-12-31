import { MigrationInterface, QueryRunner } from 'typeorm';
import { CellCapacityGuard1710000000090 } from './1710000000090-CellCapacityGuard';

/**
 * Inner size of a cell, and the same guard as before with one more rule: a unit of the goods must go into the cell
 * in an allowed orientation. Nothing is checked while a size is missing, so existing data stays as it is.
 * The rule repeats `fitsCell()` in modules/inventory/domain/cell-fit.ts.
 */
export class CellDimensions1710000000130 implements MigrationInterface {
  name = 'CellDimensions1710000000130';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE cells
        ADD COLUMN length_cm numeric(8,1) CHECK (length_cm > 0),
        ADD COLUMN width_cm numeric(8,1) CHECK (width_cm > 0),
        ADD COLUMN height_cm numeric(8,1) CHECK (height_cm > 0)`);
    await q.query(`
      CREATE FUNCTION size_cm(value jsonb) RETURNS numeric LANGUAGE sql IMMUTABLE AS $$
        SELECT CASE WHEN jsonb_typeof(value) = 'number' OR (value #>> '{}') ~ '^[0-9]+(\\.[0-9]+)?$'
                    THEN NULLIF(GREATEST((value #>> '{}')::numeric, 0), 0) END
      $$`);
    await q.query(`
      CREATE OR REPLACE FUNCTION enforce_cell_capacity() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        cell record;
        load record;
        goods jsonb;
        size numeric[];
        room numeric[];
        upright boolean;
      BEGIN
        IF NEW.cell_id IS NULL OR NEW.quantity <= 0 OR current_setting('app.stock_count', true) = 'on' THEN
          RETURN NULL;
        END IF;
        IF TG_OP = 'UPDATE' AND NEW.cell_id IS NOT DISTINCT FROM OLD.cell_id
           AND NEW.product_id = OLD.product_id AND NEW.quantity <= OLD.quantity THEN
          RETURN NULL;
        END IF;
        PERFORM 1 FROM cells WHERE id = NEW.cell_id AND (max_weight IS NOT NULL OR max_volume IS NOT NULL
          OR (length_cm IS NOT NULL AND width_cm IS NOT NULL AND height_cm IS NOT NULL));
        IF NOT FOUND THEN RETURN NULL; END IF;
        -- Two writers into one cell must see each other's goods. NO KEY: the foreign key check of each insert
        -- already holds KEY SHARE on the cell, so a plain FOR UPDATE would deadlock them.
        SELECT code, max_weight, max_volume, length_cm, width_cm, height_cm INTO cell
          FROM cells WHERE id = NEW.cell_id FOR NO KEY UPDATE;

        SELECT attributes INTO goods FROM products WHERE id = NEW.product_id AND tenant_id = NEW.tenant_id;
        size := ARRAY[size_cm(goods #> '{dimensions,length}'), size_cm(goods #> '{dimensions,width}'),
                      size_cm(goods #> '{dimensions,height}')];
        room := ARRAY[cell.length_cm, cell.width_cm, cell.height_cm];
        upright := COALESCE(goods -> 'thisSideUp' = 'true'::jsonb, false);
        IF array_position(size, NULL) IS NULL AND array_position(room, NULL) IS NULL AND NOT (CASE WHEN upright
          THEN size[3] <= room[3] AND LEAST(size[1], size[2]) <= LEAST(room[1], room[2])
               AND GREATEST(size[1], size[2]) <= GREATEST(room[1], room[2])
          ELSE (SELECT bool_and(s.v <= r.v)
                FROM (SELECT v, row_number() OVER (ORDER BY v) AS n FROM unnest(size) AS v) s
                JOIN (SELECT v, row_number() OVER (ORDER BY v) AS n FROM unnest(room) AS v) r USING (n))
          END) THEN
          RAISE EXCEPTION USING ERRCODE = 'IV002', MESSAGE = format(
            'Товар %s см не помещается в ячейку %s: %s см%s',
            (SELECT string_agg(replace(trim_scale(v)::text, '.', ','), '×' ORDER BY n) FROM unnest(size) WITH ORDINALITY AS t(v, n)),
            cell.code,
            (SELECT string_agg(replace(trim_scale(v)::text, '.', ','), '×' ORDER BY n) FROM unnest(room) WITH ORDINALITY AS t(v, n)),
            CASE WHEN upright THEN '. Класть его на бок нельзя' ELSE '' END);
        END IF;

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
  }

  public async down(q: QueryRunner): Promise<void> {
    const guard = new CellCapacityGuard1710000000090();
    await guard.down(q);
    await guard.up(q);
    await q.query(`DROP FUNCTION size_cm(jsonb)`);
    await q.query(
      `ALTER TABLE cells DROP COLUMN length_cm, DROP COLUMN width_cm, DROP COLUMN height_cm`,
    );
  }
}
