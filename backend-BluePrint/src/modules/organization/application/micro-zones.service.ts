import { Injectable } from '@nestjs/common';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { assertWarehouseAllowed } from '../../../shared/authz/warehouse-scope';
import { AppException } from '../../../shared/exceptions/app.exception';
import { SYSTEM_DEFAULT_CODE } from '../domain/system-storage';
import { Capability } from '../domain/capability.model';
import { OrganizationService } from './organization.service';

export const ZONE_CODE = /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/;

export interface MicroZone {
  id: string;
  code: string;
  name: string;
  products: number;
  quantity: number;
  racks: number;
  cells: number;
}

/** An addressed cell: rack → level → place. */
export interface MicroCell {
  code: string;
  rack: number;
  level: number;
  position: number;
}

export const MAX_CELLS_PER_REQUEST = 1000;

const pad = (n: number) => String(n).padStart(2, '0');

/** Cells of `racks` new racks, numbered after the racks the zone already has. */
export function planCells(
  firstRack: number,
  racks: number,
  levels: number,
  cellsPerLevel: number,
): MicroCell[] {
  const cells: MicroCell[] = [];
  for (let rack = firstRack; rack < firstRack + racks; rack++)
    for (let level = 1; level <= levels; level++)
      for (let position = 1; position <= cellsPerLevel; position++)
        cells.push({ code: `${pad(rack)}-${pad(level)}-${pad(position)}`, rack, level, position });
  return cells;
}

/**
 * Zones are zone rows in the organisation's default warehouse. Each has one stock cell ('01'), which
 * holds the zone's stock, and optionally addressed cells (racks and levels).
 */
@Injectable()
export class MicroZonesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly organization: OrganizationService,
  ) {}

  async list(tenantId: string, allowed: string[] | null = null): Promise<{ items: MicroZone[] }> {
    await this.organization.assertCapability(tenantId, Capability.INVENTORY_VIEW);
    const rows = await this.dataSource.query(
      `SELECT z.id, z.code, z.name,
              COUNT(DISTINCT i.product_id) FILTER (WHERE i.quantity > 0)::int AS products,
              COALESCE(SUM(i.quantity), 0)::int AS quantity,
              COUNT(DISTINCT c.aisle)::int AS racks,
              COUNT(DISTINCT c.id) FILTER (WHERE c.aisle IS NOT NULL)::int AS cells
       FROM zones z
       JOIN warehouses w ON w.id = z.warehouse_id AND w.tenant_id = z.tenant_id AND w.code = $2
       LEFT JOIN cells c ON c.zone_id = z.id AND c.tenant_id = z.tenant_id AND c.is_active = true
       LEFT JOIN inventory_items i ON i.cell_id = c.id AND i.tenant_id = z.tenant_id
       WHERE z.tenant_id = $1 AND z.is_active = true AND z.code <> $2
         AND ($3::uuid[] IS NULL OR z.warehouse_id = ANY($3::uuid[]))
       GROUP BY z.id, z.code, z.name
       ORDER BY z.code`,
      [tenantId, SYSTEM_DEFAULT_CODE, allowed],
    );
    return { items: rows };
  }

  async create(
    tenantId: string,
    name: string,
    code: string,
    allowed: string[] | null = null,
  ): Promise<MicroZone> {
    await this.organization.assertCapability(tenantId, Capability.INVENTORY_WRITE);
    const normalised = code.trim().toUpperCase();
    if (
      !ZONE_CODE.test(normalised) ||
      normalised.length > 20 ||
      normalised === SYSTEM_DEFAULT_CODE
    ) {
      throw AppException.unprocessable('Код зоны: латинские буквы, цифры и дефис, до 20 символов');
    }
    const id = randomUUID();
    await this.dataSource.transaction(async (m) => {
      const [wh] = await m.query(`SELECT id FROM warehouses WHERE tenant_id = $1 AND code = $2`, [
        tenantId,
        SYSTEM_DEFAULT_CODE,
      ]);
      if (!wh) throw AppException.unprocessable('Склад организации ещё не создан');
      assertWarehouseAllowed(allowed, wh.id);
      const [taken] = await m.query(`SELECT 1 FROM zones WHERE warehouse_id = $1 AND code = $2`, [
        wh.id,
        normalised,
      ]);
      if (taken) throw AppException.conflict(`Зона с кодом «${normalised}» уже есть`);
      await m.query(
        `INSERT INTO zones (id, tenant_id, warehouse_id, name, code, type, is_active)
         VALUES ($1, $2, $3, $4, $5, 'STORAGE', true)`,
        [id, tenantId, wh.id, name.trim(), normalised],
      );
      await m.query(
        `INSERT INTO cells (id, tenant_id, warehouse_id, zone_id, code, is_active, is_occupied)
         VALUES ($1, $2, $3, $4, '01', true, false)`,
        [randomUUID(), tenantId, wh.id, id],
      );
    });
    return {
      id,
      code: normalised,
      name: name.trim(),
      products: 0,
      quantity: 0,
      racks: 0,
      cells: 0,
    };
  }

  async cells(
    tenantId: string,
    zoneId: string,
    allowed: string[] | null = null,
  ): Promise<{ items: MicroCell[] }> {
    await this.organization.assertCapability(tenantId, Capability.INVENTORY_VIEW);
    const rows = await this.dataSource.query(
      `SELECT c.code, c.aisle::int AS rack, c.level::int AS level, c.position::int AS position
       FROM cells c
       WHERE c.tenant_id = $1 AND c.zone_id = $2 AND c.is_active = true AND c.aisle ~ '^[0-9]{1,9}$' AND c.level ~ '^[0-9]{1,9}$' AND c.position ~ '^[0-9]{1,9}$'
         AND ($3::uuid[] IS NULL OR c.warehouse_id = ANY($3::uuid[]))
       ORDER BY rack, level, position`,
      [tenantId, zoneId, allowed],
    );
    return { items: rows };
  }

  /** Adds racks to a zone and numbers their cells. Stock is not moved: it stays on the zone. */
  async addRacks(
    tenantId: string,
    zoneId: string,
    racks: number,
    levels: number,
    cellsPerLevel: number,
    allowed: string[] | null = null,
  ): Promise<{ created: number; firstCode: string; lastCode: string }> {
    await this.organization.assertCapability(tenantId, Capability.INVENTORY_WRITE);
    const total = racks * levels * cellsPerLevel;
    if (!(total >= 1 && total <= MAX_CELLS_PER_REQUEST)) {
      throw AppException.unprocessable(
        `За один раз можно создать от 1 до ${MAX_CELLS_PER_REQUEST} ячеек (получается ${total})`,
      );
    }
    return this.dataSource.transaction(async (m) => {
      // The row lock keeps two parallel requests from numbering the same rack.
      const [zone] = await m.query(
        `SELECT id, warehouse_id FROM zones
         WHERE id = $1 AND tenant_id = $2 AND is_active = true AND code <> $3 FOR UPDATE`,
        [zoneId, tenantId, SYSTEM_DEFAULT_CODE],
      );
      if (!zone) throw AppException.notFound('Zone', zoneId);
      assertWarehouseAllowed(allowed, zone.warehouse_id);
      const [{ last }] = await m.query(
        `SELECT COALESCE(MAX(aisle::int), 0)::int AS last FROM cells
         WHERE zone_id = $1 AND tenant_id = $2 AND aisle ~ '^[0-9]+$'`,
        [zoneId, tenantId],
      );
      const plan = planCells(last + 1, racks, levels, cellsPerLevel);
      await m.query(
        `INSERT INTO cells (tenant_id, warehouse_id, zone_id, code, aisle, level, position)
         SELECT $1, $2, $3, t.code, t.aisle, t.level, t.position
         FROM unnest($4::text[], $5::text[], $6::text[], $7::text[]) AS t(code, aisle, level, position)`,
        [
          tenantId,
          zone.warehouse_id,
          zoneId,
          plan.map((c) => c.code),
          plan.map((c) => String(c.rack)),
          plan.map((c) => String(c.level)),
          plan.map((c) => String(c.position)),
        ],
      );
      return {
        created: plan.length,
        firstCode: plan[0].code,
        lastCode: plan[plan.length - 1].code,
      };
    });
  }
}

/** The cell that holds stock for a zone. Throws when the zone is unknown, inactive or foreign. */
export async function resolveZoneCellId(
  dataSource: DataSource,
  tenantId: string,
  zoneId: string,
  allowed: string[] | null = null,
): Promise<string> {
  const [row] = await dataSource.query(
    `SELECT c.id, z.warehouse_id FROM zones z
       JOIN cells c ON c.zone_id = z.id AND c.tenant_id = z.tenant_id AND c.is_active = true
      WHERE z.id = $1 AND z.tenant_id = $2 AND z.is_active = true
      ORDER BY (c.aisle IS NULL) DESC, c.code LIMIT 1`,
    [zoneId, tenantId],
  );
  if (!row) throw AppException.notFound('Zone', zoneId);
  assertWarehouseAllowed(allowed, row.warehouse_id);
  return row.id as string;
}
