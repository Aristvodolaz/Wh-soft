import { Injectable } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { AppException } from '../../../../shared/exceptions/app.exception';

export class ReportDto {
  @ApiProperty() title: string;
  @ApiProperty({ type: [String] }) header: string[];
  @ApiProperty({ description: 'One array per row, in header order', type: [Array] })
  rows: Array<Array<string | number | null>>;
}

export const REPORT_KINDS = ['stock', 'movements', 'orders', 'employees', 'kpi'] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

/** A longer report is refused: a file cut short would look complete. */
export const MAX_ROWS = 50_000;

const time = (column: string) =>
  `to_char(${column} AT TIME ZONE t.time_zone, 'DD.MM.YYYY HH24:MI')`;
/** Days are calendar days of the organization; both ends are included. */
const within = (column: string) =>
  `${column} >= $3::date::timestamp AT TIME ZONE t.time_zone
   AND ${column} < ($4::date + 1)::timestamp AT TIME ZONE t.time_zone`;
const MOVED_AT = 'COALESCE(m.completed_at, m.created_at)';
const ENDED_AT = 'COALESCE(k.completed_at, k.updated_at)';

/** $1 tenant, $2 warehouse, $3 and $4 the first and the last day (reports with a period). */
const REPORTS: Record<
  ReportKind,
  { title: string; period: boolean; header: string[]; sql: string }
> = {
  stock: {
    title: 'Остатки',
    period: false,
    header: [
      'Артикул',
      'Товар',
      'Зона',
      'Ячейка',
      'Партия',
      'Годен до',
      'Количество',
      'В резерве',
      'Доступно',
    ],
    sql: `
      SELECT json_build_array(p.sku, p.name, z.name, c.code, i.lot_number, to_char(i.expiry_date, 'DD.MM.YYYY'),
                              i.quantity, i.reserved_quantity, i.quantity - i.reserved_quantity) AS row
      FROM inventory_items i
      JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
      LEFT JOIN cells c ON c.id = i.cell_id
      LEFT JOIN zones z ON z.id = c.zone_id
      WHERE i.tenant_id = $1 AND i.warehouse_id = $2 AND i.quantity <> 0
      ORDER BY p.sku, c.code, i.id`,
  },
  movements: {
    title: 'Операции',
    period: true,
    header: [
      'Дата',
      'Операция',
      'Артикул',
      'Товар',
      'Количество',
      'Из зоны',
      'Из ячейки',
      'В зону',
      'В ячейку',
      'Партия',
      'Основание',
      'Сотрудник',
    ],
    sql: `
      SELECT json_build_array(${time(MOVED_AT)},
               CASE m.type WHEN 'INBOUND' THEN 'Приход' WHEN 'OUTBOUND' THEN 'Расход' WHEN 'TRANSFER' THEN 'Перемещение'
                           WHEN 'ADJUSTMENT' THEN 'Корректировка' WHEN 'RETURN' THEN 'Возврат' WHEN 'DAMAGED' THEN 'Брак' END,
               p.sku, p.name, m.quantity, fz.name, f.code, tz.name, d.code, m.lot_number, m.reference,
               NULLIF(concat_ws(' ', u.first_name, u.last_name), '')) AS row
      FROM inventory_movements m
      JOIN tenants t ON t.id = m.tenant_id
      JOIN products p ON p.id = m.product_id AND p.tenant_id = m.tenant_id
      LEFT JOIN cells f ON f.id = m.from_cell_id
      LEFT JOIN zones fz ON fz.id = f.zone_id
      LEFT JOIN cells d ON d.id = m.to_cell_id
      LEFT JOIN zones tz ON tz.id = d.zone_id
      LEFT JOIN users u ON u.id = m.performed_by AND u.tenant_id = m.tenant_id
      WHERE m.tenant_id = $1 AND m.warehouse_id = $2 AND m.status = 'COMPLETED' AND ${within(MOVED_AT)}
      ORDER BY ${MOVED_AT} DESC, m.id`,
  },
  orders: {
    title: 'Заказы',
    period: true,
    header: [
      'Номер',
      'Тип',
      'Статус',
      'Клиент',
      'Создан',
      'Подтверждён',
      'Отгружен',
      'Позиций',
      'Заказано',
      'Собрано',
    ],
    sql: `
      SELECT json_build_array(o.order_number,
               CASE o.type WHEN 'INBOUND' THEN 'Входящий' WHEN 'OUTBOUND' THEN 'Исходящий'
                           WHEN 'TRANSFER' THEN 'Перемещение' WHEN 'RETURN' THEN 'Возврат' END,
               CASE o.status WHEN 'DRAFT' THEN 'Черновик' WHEN 'CONFIRMED' THEN 'Подтверждён' WHEN 'IN_PICKING' THEN 'В сборке'
                             WHEN 'PICKED' THEN 'Собран' WHEN 'IN_PACKING' THEN 'В упаковке' WHEN 'PACKED' THEN 'Упакован'
                             WHEN 'SHIPPED' THEN 'Отгружен' WHEN 'DELIVERED' THEN 'Доставлен'
                             WHEN 'CANCELLED' THEN 'Отменён' WHEN 'RETURNED' THEN 'Возвращён' END,
               o.customer_name, ${time('o.created_at')}, ${time('o.confirmed_at')}, ${time('o.shipped_at')},
               l.lines, l.requested, l.picked) AS row
      FROM orders o
      JOIN tenants t ON t.id = o.tenant_id
      CROSS JOIN LATERAL (
        SELECT COUNT(*) AS lines, COALESCE(SUM(requested_quantity), 0) AS requested, COALESCE(SUM(picked_quantity), 0) AS picked
        FROM order_items WHERE order_id = o.id AND tenant_id = o.tenant_id
      ) l
      WHERE o.tenant_id = $1 AND o.warehouse_id = $2 AND ${within('o.created_at')}
      ORDER BY o.created_at DESC, o.id`,
  },
  employees: {
    title: 'Работа сотрудников',
    period: true,
    header: ['Сотрудник', 'Выполнено заданий', 'Сорвано', 'Качество, %', 'Среднее время, мин'],
    sql: `
      SELECT json_build_array(concat_ws(' ', u.first_name, u.last_name), s.done, s.failed,
                              ROUND(100.0 * s.done / (s.done + s.failed), 1), ROUND(s.minutes::numeric, 1)) AS row
      FROM (
        SELECT k.assigned_to, COUNT(*) FILTER (WHERE k.status = 'COMPLETED') AS done,
               COUNT(*) FILTER (WHERE k.status = 'FAILED') AS failed,
               AVG(EXTRACT(EPOCH FROM k.completed_at - k.started_at) / 60) FILTER (WHERE k.status = 'COMPLETED') AS minutes
        FROM tasks k JOIN tenants t ON t.id = k.tenant_id
        WHERE k.tenant_id = $1 AND k.warehouse_id = $2 AND k.status IN ('COMPLETED', 'FAILED') AND ${within(ENDED_AT)}
        GROUP BY k.assigned_to
      ) s
      JOIN users u ON u.id = s.assigned_to AND u.tenant_id = $1
      ORDER BY s.done DESC, u.last_name, u.id`,
  },
  // The same definitions as AnalyticsService.getPerformance, for the chosen days.
  kpi: {
    title: 'Показатели склада',
    period: true,
    header: ['Показатель', 'Значение', 'Единица'],
    sql: `
      WITH shipped AS (
        SELECT COUNT(*) AS orders,
               PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM o.shipped_at - o.confirmed_at) / 3600)::numeric AS hours
        FROM orders o JOIN tenants t ON t.id = o.tenant_id
        WHERE o.tenant_id = $1 AND o.warehouse_id = $2 AND o.type = 'OUTBOUND' AND ${within('o.shipped_at')}
      ), created AS (
        SELECT COUNT(*) AS orders FROM orders o JOIN tenants t ON t.id = o.tenant_id
        WHERE o.tenant_id = $1 AND o.warehouse_id = $2 AND ${within('o.created_at')}
      ), work AS (
        SELECT COUNT(*) FILTER (WHERE k.status = 'COMPLETED') AS done,
               COUNT(*) FILTER (WHERE k.status = 'FAILED') AS failed,
               COUNT(*) FILTER (WHERE k.type = 'PICK' AND k.status = 'COMPLETED') AS picked,
               COUNT(*) FILTER (WHERE k.type = 'PICK') AS picks,
               COUNT(*) FILTER (WHERE k.type = 'REPLENISH' AND k.status = 'COMPLETED') AS replenished,
               COUNT(*) FILTER (WHERE k.type = 'LOAD' AND k.status = 'COMPLETED') AS loaded
        FROM tasks k JOIN tenants t ON t.id = k.tenant_id
        WHERE k.tenant_id = $1 AND k.warehouse_id = $2 AND k.status IN ('COMPLETED', 'FAILED') AND ${within(ENDED_AT)}
      ), moved AS (
        SELECT COALESCE(SUM(m.quantity) FILTER (WHERE m.type = 'INBOUND'), 0) AS received,
               COALESCE(SUM(m.quantity) FILTER (WHERE m.type = 'OUTBOUND'), 0) AS issued
        FROM inventory_movements m JOIN tenants t ON t.id = m.tenant_id
        WHERE m.tenant_id = $1 AND m.warehouse_id = $2 AND m.status = 'COMPLETED' AND ${within(MOVED_AT)}
      )
      SELECT json_build_array(v.name, v.value, v.unit) AS row
      FROM created, shipped, work, moved, LATERAL (VALUES
        (1, 'Создано заказов', created.orders::numeric, 'шт.'),
        (2, 'Отгружено заказов', shipped.orders, 'шт.'),
        (3, 'Медиана от подтверждения до отгрузки', ROUND(shipped.hours, 1), 'ч'),
        (4, 'Точность сборки', ROUND(100.0 * work.picked / NULLIF(work.picks, 0), 1), '%'),
        (5, 'Выполнено заданий', work.done, 'шт.'),
        (6, 'Сорвано заданий', work.failed, 'шт.'),
        (7, 'Выполнено пополнений', work.replenished, 'шт.'),
        (8, 'Выполнено погрузок', work.loaded, 'шт.'),
        (9, 'Принято товара', moved.received, 'ед.'),
        (10, 'Отпущено товара', moved.issued, 'ед.')
      ) AS v(n, name, value, unit)
      WHERE EXISTS (SELECT 1 FROM warehouses w WHERE w.id = $2 AND w.tenant_id = $1)
      ORDER BY v.n`,
  },
};

function isDay(value: string | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const day = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(value);
}

@Injectable()
export class ReportsService {
  constructor(private readonly dataSource: DataSource) {}

  async build(
    tenantId: string,
    warehouseId: string,
    kind: ReportKind,
    from?: string,
    to?: string,
    maxRows = MAX_ROWS,
  ): Promise<ReportDto> {
    const { title, header, sql, period } = REPORTS[kind];
    if (period && (!isDay(from) || !isDay(to) || from > to)) {
      throw AppException.unprocessable('Укажите период: дата начала не позже даты окончания');
    }
    const params = period ? [tenantId, warehouseId, from, to] : [tenantId, warehouseId];
    const found: Array<{ row: ReportDto['rows'][number] }> = await this.dataSource.query(
      `${sql} LIMIT ${maxRows + 1}`,
      params,
    );
    if (found.length > maxRows) {
      throw AppException.unprocessable(
        `В отчёте больше ${maxRows} строк.${period ? ' Выберите период короче' : ''}`,
      );
    }
    return { title, header, rows: found.map((f) => f.row) };
  }
}
