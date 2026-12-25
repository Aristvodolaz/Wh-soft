import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Order, OrderStatus, OrderType } from '../../domain/entities/order.entity';
import { limitToListPage } from '../../../inventory/infrastructure/repositories/list-page.sql';

export interface OrderFilters {
  warehouseId?: string;
  allowedWarehouseIds?: string[] | null;
  type?: OrderType;
  status?: OrderStatus;
  search?: string;
  start?: string;
  endExclusive?: string;
  timezone?: string;
  cursor?: string;
  limit?: number;
}

export function localDateStartToUtcIso(dateStr: string, tzName: string): string {
  // Parse YYYY-MM-DD as midnight in target IANA timezone cleanly via Intl offset calculation
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) {
    return new Date(dateStr).toISOString();
  }
  const [yr, mo, dy] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const utcGuess = Date.UTC(yr, mo - 1, dy, 0, 0, 0);
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tzName || 'UTC',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const parts = Object.fromEntries(
    dtf.formatToParts(new Date(utcGuess)).map((p) => [p.type, p.value]),
  );
  const tzAsUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  const offsetMs = tzAsUtc - utcGuess;
  return new Date(utcGuess - offsetMs).toISOString();
}

@Injectable()
export class OrderRepository {
  constructor(
    @InjectRepository(Order)
    private readonly repo: Repository<Order>,
  ) {}

  findAllByTenant(tenantId: string, filters: OrderFilters = {}): Promise<Order[]> {
    // Empty explicit warehouse ACL denies all orders immediately
    if (Array.isArray(filters.allowedWarehouseIds) && filters.allowedWarehouseIds.length === 0) {
      return Promise.resolve([]);
    }

    const qb = this.repo
      .createQueryBuilder('order')
      .where('order.tenant_id = :tenantId', { tenantId });

    if (filters.warehouseId) {
      qb.andWhere('order.warehouse_id = :warehouseId', { warehouseId: filters.warehouseId });
    } else if (Array.isArray(filters.allowedWarehouseIds)) {
      qb.andWhere('order.warehouse_id IN (:...allowedWarehouseIds)', {
        allowedWarehouseIds: filters.allowedWarehouseIds,
      });
    }
    if (filters.type) {
      qb.andWhere('order.type = :type', { type: filters.type });
    }
    if (filters.status) {
      qb.andWhere('order.status = :status', { status: filters.status });
    }

    // Filter on actual shipment timestamp (order_shipments events OR orders.shipped_at), BEFORE pagination.
    // When status=SHIPPED is requested, filter STRICTLY by orders.shipped_at so earlier partial shipment events
    // never pull a completed order into the wrong completion day or mix shipment counts with order counts.
    if (filters.start || filters.endExclusive) {
      const tz = filters.timezone || 'UTC';
      const conds: string[] = [];
      const osConds: string[] = ['os.order_id = order.id', 'os.tenant_id = order.tenant_id'];
      const params: Record<string, string> = {};

      if (filters.start) {
        params.startUtc = localDateStartToUtcIso(filters.start, tz);
        osConds.push('os.created_at >= :startUtc');
        conds.push('order.shipped_at >= :startUtc');
      }
      if (filters.endExclusive) {
        params.endUtc = localDateStartToUtcIso(filters.endExclusive, tz);
        osConds.push('os.created_at < :endUtc');
        conds.push('order.shipped_at < :endUtc');
      }
      const shippedAtClause =
        conds.length > 0
          ? `(order.shipped_at IS NOT NULL AND ${conds.join(' AND ')} AND order.status != 'CANCELLED')`
          : 'FALSE';
      if (filters.status === OrderStatus.SHIPPED) {
        qb.andWhere(shippedAtClause, params);
      } else {
        qb.andWhere(
          `((EXISTS (SELECT 1 FROM order_shipments os WHERE ${osConds.join(' AND ')}) AND order.status != 'CANCELLED') OR ${shippedAtClause})`,
          params,
        );
      }
    }

    return limitToListPage(qb, filters, [
      '"order"."order_number"',
      '"order"."customer_name"',
    ]).getMany();
  }

  findById(id: string, tenantId: string): Promise<Order | null> {
    return this.repo.findOne({
      where: { id, tenantId },
      relations: ['items', 'items.product'],
    });
  }

  existsByOrderNumber(orderNumber: string, tenantId: string, excludeId?: string): Promise<boolean> {
    const qb = this.repo
      .createQueryBuilder('o')
      .where('o.order_number = :orderNumber AND o.tenant_id = :tenantId', {
        orderNumber,
        tenantId,
      });

    if (excludeId) {
      qb.andWhere('o.id != :excludeId', { excludeId });
    }

    return qb.getExists();
  }

  save(order: Order): Promise<Order> {
    return this.repo.save(order);
  }
}
