import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AppException } from '../../../../shared/exceptions/app.exception';
import {
  CargoItem,
  PackResult,
  packVehicle,
  verifyPlan,
} from '../../domain/loading/guillotine-packer';
import { BoxInfo, LoadStep, loadSteps } from '../../domain/loading/scheme';
import { systemActor } from '../../../tasks/application/policies/task-access.policy';
import { TasksService } from '../../../tasks/application/services/tasks.service';
import { TaskType } from '../../../tasks/domain/entities/task.entity';
import { LoadingPlanDto, LoadingTaskDto } from '../dto/optimization.dto';
import { VehiclesService } from './vehicles.service';

const MAX_UNITS = 500;
/** Orders that no longer have, or do not have yet, goods to load. */
const NOT_LOADABLE = ['DRAFT', 'SHIPPED', 'DELIVERED', 'CANCELLED', 'RETURNED'];

export interface LoadingPlan extends PackResult {
  /** Order of unloading — what the driver sees along the route. */
  unloadSequence: Array<{ stop: number; boxes: number; weightKg: number }>;
  verification: string[];
}

/** What the terminal gets inside the LOAD task (`metadata.loadingPlan`). */
export interface LoadingScheme {
  vehicle: { name: string; plate: string | null; length: number; width: number; height: number };
  steps: LoadStep[];
  volumePct: number;
  payloadPct: number;
  weightKg: number;
  /** Centre of gravity, cm: x from the front wall, y from the left side. */
  cog: { x: number; y: number };
  warnings: string[];
}

export interface LoadingTaskResult {
  scheme: LoadingScheme;
  unplaced: Array<BoxInfo & { reason: string }>;
  computeMs: number;
  taskId: string | null;
}

type Box = CargoItem & BoxInfo;

@Injectable()
export class LoadingService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly vehicles: VehiclesService,
    private readonly tasks: TasksService,
  ) {}

  async plan(tenantId: string, dto: LoadingPlanDto): Promise<LoadingPlan> {
    let cargo: CargoItem[] = (dto.cargo ?? []).map((c) => ({ ...c }));
    if (dto.orders?.length) cargo = cargo.concat(await this.cargoFromOrders(tenantId, dto.orders));
    if (!cargo.length)
      throw AppException.unprocessable('Provide `cargo` or `orders` with at least one item');
    if (cargo.length > MAX_UNITS)
      throw AppException.unprocessable(`Too many boxes (${cargo.length} > ${MAX_UNITS})`);

    const res = await packVehicle(cargo, dto.vehicle, {
      timeLimitMs: Math.min(dto.timeLimitMs ?? 5000, 5000),
    });

    const seq = new Map<number, { boxes: number; weightKg: number }>();
    for (const p of res.placements) {
      const s = seq.get(p.stop) ?? { boxes: 0, weightKg: 0 };
      s.boxes++;
      s.weightKg += p.weightKg;
      seq.set(p.stop, s);
    }
    return {
      ...res,
      unloadSequence: [...seq.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([stop, v]) => ({ stop, ...v })),
      verification: verifyPlan(cargo, dto.vehicle, res.placements),
    };
  }

  /** Calculates the scheme for a catalogue vehicle and, unless it is a dry run, hands it to the terminal as a task. */
  async createTask(
    tenantId: string,
    warehouseId: string,
    dto: LoadingTaskDto,
  ): Promise<LoadingTaskResult> {
    const vehicle = await this.vehicles.get(tenantId, dto.vehicleId);
    const orderIds = [...new Set(dto.orders.map((o) => o.orderId))];
    if (orderIds.length !== dto.orders.length)
      throw AppException.unprocessable('Заказ указан дважды');
    await this.assertLoadable(tenantId, warehouseId, orderIds);

    const boxes = await this.cargoFromOrders(tenantId, dto.orders);
    const { name, plate, axles, length, width, height, maxPayloadKg } = vehicle;
    const body = { length, width, height, maxPayloadKg };
    // A person waits for this answer, so the budget is below the 5 s the plan allows.
    const res = await packVehicle(boxes, { ...body, ...axles }, { timeLimitMs: 2000 });
    const byId = new Map(boxes.map((b) => [b.id, b]));
    const info = (id: string): BoxInfo => {
      const b = byId.get(id)!;
      return { name: b.name, sku: b.sku, order: b.order };
    };
    const scheme: LoadingScheme = {
      vehicle: { name, plate, length: body.length, width: body.width, height: body.height },
      steps: loadSteps(res.placements, body.width, info),
      volumePct: res.metrics.volumeUtilizationPct,
      payloadPct: res.metrics.payloadUtilizationPct,
      weightKg: res.metrics.loadedWeightKg,
      cog: { x: Math.round(res.metrics.cog.x), y: Math.round(res.metrics.cog.y) },
      warnings: res.violations.map((v) => v.message),
    };
    const unplaced = res.unplaced.map((u) => ({ ...info(u.id), reason: u.reason }));
    const result = { scheme, unplaced, computeMs: res.computeMs, taskId: null };
    if (dto.dryRun) return result;

    if (unplaced.length) {
      throw AppException.unprocessable(
        `Не помещается мест: ${unplaced.length}. Уберите заказ или выберите другую машину`,
      );
    }
    if (scheme.warnings.length && !dto.acceptWarnings) {
      throw AppException.unprocessable(`Нужно подтверждение: ${scheme.warnings.join('; ')}`);
    }
    const stops = new Set(dto.orders.map((o) => o.stop)).size;
    return this.dataSource.transaction(async (manager) => {
      // Refuse instead of waiting: a waiting request would hold a connection that createTask needs.
      const [{ free }] = await manager.query(
        `SELECT pg_try_advisory_xact_lock(hashtextextended('inventum.loading:' || $1, 0)) AS free`,
        [tenantId],
      );
      if (!free)
        throw AppException.conflict('Другое задание на погрузку создаётся прямо сейчас. Повторите');
      const busy = await manager.query(
        `SELECT 1 FROM tasks WHERE tenant_id = $1 AND type = 'LOAD' AND status IN ('PENDING','ASSIGNED','IN_PROGRESS')
           AND jsonb_exists_any(metadata->'orderIds', $2::text[]) LIMIT 1`,
        [tenantId, orderIds],
      );
      if (busy.length)
        throw AppException.conflict('По одному из заказов уже есть открытое задание на погрузку');
      const task = await this.tasks.createTask(systemActor(tenantId), {
        warehouseId,
        type: TaskType.LOAD,
        title: `Погрузка: ${[name, plate].filter(Boolean).join(', ')}`,
        description: `Мест: ${scheme.steps.length}, заказов: ${orderIds.length}, точек маршрута: ${stops}`,
        quantity: scheme.steps.length,
        assignedTo: dto.assignedTo,
        metadata: { vehicleId: vehicle.id, orderIds, loadingPlan: scheme },
      });
      return { ...result, taskId: task.id };
    });
  }

  private async assertLoadable(
    tenantId: string,
    warehouseId: string,
    orderIds: string[],
  ): Promise<void> {
    const rows: Array<{ order_number: string; type: string; status: string }> =
      await this.dataSource.query(
        `SELECT order_number, type, status FROM orders
       WHERE tenant_id = $1 AND warehouse_id = $2 AND id = ANY($3::uuid[])`,
        [tenantId, warehouseId, orderIds],
      );
    if (rows.length !== orderIds.length)
      throw AppException.unprocessable('Заказ не найден на этом складе');
    const wrong = rows.filter(
      (r) => !['OUTBOUND', 'TRANSFER'].includes(r.type) || NOT_LOADABLE.includes(r.status),
    );
    if (wrong.length) {
      throw AppException.unprocessable(
        `Нельзя погрузить: ${wrong.map((r) => r.order_number).join(', ')}`,
      );
    }
  }

  /** Expand order lines into individual boxes; the route position becomes the delivery stop. */
  private async cargoFromOrders(
    tenantId: string,
    orders: Array<{ orderId: string; stop: number }>,
  ): Promise<Box[]> {
    const ids = orders.map((o) => o.orderId);
    const stopByOrder = new Map(orders.map((o) => [o.orderId, o.stop]));

    const rows: Array<{
      order_id: string;
      order_number: string;
      product_id: string;
      sku: string;
      name: string;
      qty: number;
      weight: string | null;
      volume: string | null;
      attributes: Record<string, unknown> | null;
    }> = await this.dataSource.query(
      `
      SELECT oi.order_id, o.order_number, p.id AS product_id, p.sku, p.name,
             SUM(oi.requested_quantity)::int AS qty, p.weight, p.volume, p.attributes
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      JOIN products p ON p.id = oi.product_id
      WHERE oi.tenant_id = $1 AND oi.order_id = ANY($2::uuid[])
      GROUP BY oi.order_id, o.order_number, p.id
      ORDER BY o.order_number, p.sku
      `,
      [tenantId, ids],
    );
    if (!rows.length) throw AppException.notFound('Order items for the given orders');

    const missing = new Map<
      string,
      { productId: string; sku: string; name: string; weight: number | null }
    >();
    const items: Box[] = [];
    for (const r of rows) {
      const dims = this.dimensionsOf(r.attributes, r.volume);
      if (!dims || !(Number(r.weight) > 0)) {
        missing.set(r.product_id, {
          productId: r.product_id,
          sku: r.sku,
          name: r.name,
          weight: r.weight === null ? null : Number(r.weight),
        });
        continue;
      }
      for (let i = 0; i < r.qty; i++) {
        items.push({
          id: `${r.order_number}:${r.sku}:${i + 1}`,
          label: `${r.sku} (${r.order_number})`,
          name: r.name,
          sku: r.sku,
          order: r.order_number,
          ...dims,
          weightKg: Number(r.weight),
          stop: stopByOrder.get(r.order_id)!,
          fragile: r.attributes?.fragile === true,
          ...(Number(r.attributes?.maxLoadAboveKg) >= 0 && r.attributes?.maxLoadAboveKg != null
            ? { maxLoadAboveKg: Number(r.attributes.maxLoadAboveKg) }
            : {}),
          thisSideUp: r.attributes?.thisSideUp === true,
        });
        if (items.length > MAX_UNITS)
          throw AppException.unprocessable(`Too many boxes (> ${MAX_UNITS})`);
      }
    }
    if (missing.size) {
      throw AppException.unprocessable('У товаров не заполнены вес или габариты', {
        products: [...missing.values()],
      });
    }
    return items;
  }

  /** attributes.dimensions {length,width,height} in cm; else a cube derived from volume (m³). */
  private dimensionsOf(
    attributes: Record<string, unknown> | null,
    volume: string | null,
  ): { l: number; w: number; h: number } | null {
    const d = attributes?.dimensions as
      | { length?: number; width?: number; height?: number }
      | undefined;
    if (d?.length && d.width && d.height)
      return { l: Number(d.length), w: Number(d.width), h: Number(d.height) };
    if (volume != null && Number(volume) > 0) {
      const side = Math.cbrt(Number(volume) * 1e6);
      return { l: side, w: side, h: side };
    }
    return null;
  }
}
