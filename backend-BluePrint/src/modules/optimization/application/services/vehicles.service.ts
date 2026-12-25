import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { rowsOf } from '../../../../shared/database/rows-of';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { AxlesDto, SaveVehicleDto } from '../dto/optimization.dto';

export interface VehicleView {
  id: string;
  name: string;
  plate: string | null;
  length: number;
  width: number;
  height: number;
  maxPayloadKg: number;
  axles: AxlesDto | null;
}

const VIEW = `id, name, plate, length_cm::float8 AS length, width_cm::float8 AS width,
  height_cm::float8 AS height, max_payload_kg::float8 AS "maxPayloadKg", axles`;

@Injectable()
export class VehiclesService {
  constructor(private readonly dataSource: DataSource) {}

  list(tenantId: string): Promise<VehicleView[]> {
    return this.dataSource.query(
      `SELECT ${VIEW} FROM vehicles WHERE tenant_id = $1 AND is_active ORDER BY name, plate`,
      [tenantId],
    );
  }

  async get(tenantId: string, id: string): Promise<VehicleView> {
    const [row] = await this.dataSource.query(
      `SELECT ${VIEW} FROM vehicles WHERE tenant_id = $1 AND id = $2 AND is_active`,
      [tenantId, id],
    );
    if (!row) throw AppException.notFound('Vehicle', id, 'Машина не найдена в справочнике');
    return row;
  }

  /** Creates the vehicle, or replaces its data when `id` is given. */
  async save(tenantId: string, dto: SaveVehicleDto, id?: string): Promise<VehicleView> {
    if (dto.axles && dto.axles.rearAxleX <= dto.axles.frontAxleX) {
      throw AppException.unprocessable(
        'Задняя ось должна быть дальше от передней стенки, чем передняя',
      );
    }
    const values = [
      tenantId,
      dto.name.trim(),
      dto.plate?.replace(/\s+/g, '').toUpperCase() || null,
      dto.length,
      dto.width,
      dto.height,
      dto.maxPayloadKg,
      dto.axles ? JSON.stringify(dto.axles) : null,
    ];
    try {
      const rows = rowsOf(
        id
          ? await this.dataSource.query(
              `UPDATE vehicles SET name = $2, plate = $3, length_cm = $4, width_cm = $5, height_cm = $6,
                 max_payload_kg = $7, axles = $8, updated_at = now()
               WHERE tenant_id = $1 AND id = $9 AND is_active RETURNING ${VIEW}`,
              [...values, id],
            )
          : await this.dataSource.query(
              `INSERT INTO vehicles (tenant_id, name, plate, length_cm, width_cm, height_cm, max_payload_kg, axles)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${VIEW}`,
              values,
            ),
      ) as VehicleView[];
      if (!rows[0]) throw AppException.notFound('Vehicle', id, 'Машина не найдена в справочнике');
      return rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw AppException.conflict('Машина с таким номером уже есть в справочнике');
      }
      throw error;
    }
  }

  /** The row stays, so an earlier plan can still be traced to its vehicle. */
  async archive(tenantId: string, id: string): Promise<void> {
    const rows = rowsOf(
      await this.dataSource.query(
        `UPDATE vehicles SET is_active = false, updated_at = now()
         WHERE tenant_id = $1 AND id = $2 AND is_active RETURNING id`,
        [tenantId, id],
      ),
    );
    if (!rows.length) throw AppException.notFound('Vehicle', id, 'Машина не найдена в справочнике');
  }
}
