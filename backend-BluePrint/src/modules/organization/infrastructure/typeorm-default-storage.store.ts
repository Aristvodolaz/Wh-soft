import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { DefaultStorage, DefaultStorageStore } from '../application/default-storage.service';
import { DefaultStorageIds } from '../domain/system-storage';

@Injectable()
export class TypeOrmDefaultStorageStore implements DefaultStorageStore {
  constructor(private readonly dataSource: DataSource) {}

  ensure(
    tenantId: string,
    ids: DefaultStorageIds,
    manager?: EntityManager,
  ): Promise<DefaultStorage> {
    const work = async (m: EntityManager): Promise<DefaultStorage> => {
      await m.query(
        `INSERT INTO "warehouses" ("id", "tenant_id", "name", "code", "timezone", "is_active", "settings")
         VALUES ($1, $2, $3, $4, 'UTC', true, $5::jsonb)
         ON CONFLICT ("tenant_id", "code") DO NOTHING`,
        [
          ids.warehouse.id,
          tenantId,
          ids.warehouse.name,
          ids.warehouse.code,
          JSON.stringify({ systemDefault: true }),
        ],
      );
      const [w] = await m.query(
        `SELECT "id" FROM "warehouses" WHERE "tenant_id" = $1 AND "code" = $2`,
        [tenantId, ids.warehouse.code],
      );

      await m.query(
        `INSERT INTO "zones" ("id", "tenant_id", "warehouse_id", "name", "code", "type", "is_active")
         VALUES ($1, $2, $3, $4, $5, 'STORAGE', true)
         ON CONFLICT ("warehouse_id", "code") DO NOTHING`,
        [ids.zone.id, tenantId, w.id, ids.zone.name, ids.zone.code],
      );
      const [z] = await m.query(
        `SELECT "id" FROM "zones" WHERE "warehouse_id" = $1 AND "code" = $2`,
        [w.id, ids.zone.code],
      );

      await m.query(
        `INSERT INTO "cells" ("id", "tenant_id", "warehouse_id", "zone_id", "code", "is_active", "is_occupied")
         VALUES ($1, $2, $3, $4, $5, true, false)
         ON CONFLICT ("zone_id", "code") DO NOTHING`,
        [ids.cell.id, tenantId, w.id, z.id, ids.cell.code],
      );
      const [c] = await m.query(`SELECT "id" FROM "cells" WHERE "zone_id" = $1 AND "code" = $2`, [
        z.id,
        ids.cell.code,
      ]);

      return { warehouseId: w.id, zoneId: z.id, cellId: c.id };
    };
    return manager ? work(manager) : this.dataSource.transaction(work);
  }
}
