import { Injectable } from '@nestjs/common';
import { ApiProperty } from '@nestjs/swagger';
import { DataSource } from 'typeorm';
import { instantOf } from '../../../../shared/database/local-day';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { MIN_TIMED_TASKS } from '../../../optimization/application/services/employee-card.service';
import {
  CELL_USE,
  onTimePct,
  pickAccuracy,
  staffLoad,
  stockTurnover,
  taskMinutes,
} from './kpi-sql';

export class ReportDto {
  @ApiProperty() title: string;
  @ApiProperty({ type: [String] }) header: string[];
  @ApiProperty({ description: 'One array per row, in header order', type: [Array] })
  rows: Array<Array<string | number | null>>;
  @ApiProperty({
    description: 'Numbers of the columns with dates: DD.MM.YYYY, with HH:MM or without',
    type: [Number],
  })
  dates: number[];
  @ApiProperty({ description: 'Zone of every time in the report', example: 'Europe/Moscow' })
  timeZone: string;
  @ApiProperty({ description: 'When the report was built, in that zone' }) generatedAt: string;
}

export const REPORT_KINDS = [
  'stock',
  'movements',
  'orders',
  'receipts',
  'shipments',
  'counts',
  'pick-errors',
  'employees',
  'kpi',
  'optimization',
] as const;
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
const ORDER_STATUS = `CASE o.status WHEN 'DRAFT' THEN 'Черновик' WHEN 'CONFIRMED' THEN 'Подтверждён' WHEN 'IN_PICKING' THEN 'В сборке'
                             WHEN 'PICKED' THEN 'Собран' WHEN 'IN_PACKING' THEN 'В упаковке' WHEN 'PACKED' THEN 'Упакован'
                             WHEN 'SHIPPED' THEN 'Отгружен' WHEN 'DELIVERED' THEN CASE o.type WHEN 'INBOUND' THEN 'Завершён' ELSE 'Доставлен' END
                             WHEN 'CANCELLED' THEN 'Отменён' WHEN 'RETURNED' THEN 'Возвращён' END`;
const FROM = instantOf('$3::date::timestamp');
const TO = instantOf('($4::date + 1)::timestamp');
const person = (u: string) => `NULLIF(concat_ws(' ', ${u}.first_name, ${u}.last_name), '')`;
const day = (column: string) => `to_char(${column}, 'DD.MM.YYYY')`;

/** $1 tenant, $2 warehouse, $3 and $4 the first and the last day (reports with a period). */
const REPORTS: Record<
  ReportKind,
  { title: string; period: boolean; header: string[]; dates?: string[]; sql: string }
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
    dates: ['Годен до'],
    sql: `
      SELECT json_build_array(p.sku, p.name, z.name, c.code, i.lot_number, ${day('i.expiry_date')},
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
    dates: ['Дата'],
    sql: `
      SELECT json_build_array(${time(MOVED_AT)},
               CASE m.type WHEN 'INBOUND' THEN 'Приход' WHEN 'OUTBOUND' THEN 'Расход' WHEN 'TRANSFER' THEN 'Перемещение'
                           WHEN 'ADJUSTMENT' THEN 'Корректировка' WHEN 'RETURN' THEN 'Возврат' WHEN 'DAMAGED' THEN 'Брак' END,
               p.sku, p.name,
               -- An adjustment keeps the size of the change; the direction is only in its note.
               CASE WHEN m.type = 'ADJUSTMENT' AND substring(m.notes from 'after=(\\d+)')::int < substring(m.notes from 'before=(\\d+)')::int
                    THEN -m.quantity ELSE m.quantity END,
               fz.name, f.code, tz.name, d.code, m.lot_number, m.reference,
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
    dates: ['Создан', 'Подтверждён', 'Отгружен'],
    sql: `
      SELECT json_build_array(o.order_number,
               CASE o.type WHEN 'INBOUND' THEN 'Входящий' WHEN 'OUTBOUND' THEN 'Исходящий'
                           WHEN 'TRANSFER' THEN 'Перемещение' WHEN 'RETURN' THEN 'Возврат' END,
               ${ORDER_STATUS},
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
  receipts: {
    title: 'Приёмка',
    period: true,
    header: [
      'Дата',
      'Поставка',
      'Поставщик',
      'Артикул',
      'Товар',
      'Ожидалось',
      'Принято',
      'Итог',
      'Не хватает',
      'Излишек',
      'Партия',
      'Серийный номер',
      'Годен до',
      'Примечание',
      'Принял',
    ],
    dates: ['Дата', 'Годен до'],
    sql: `
      SELECT json_build_array(${time('r.created_at')}, o.order_number, o.customer_name, p.sku, p.name,
               r.expected_quantity, r.accepted,
               CASE WHEN r.discrepancy < 0 THEN 'Излишек'
                    WHEN r.closes_line AND r.discrepancy > 0 THEN 'Закрыто с недостачей'
                    WHEN r.accepted = 0 THEN 'Отказ'
                    WHEN r.discrepancy > 0 THEN 'Принято частично' ELSE 'Принято полностью' END,
               GREATEST(r.discrepancy, 0), GREATEST(-r.discrepancy, 0),
               i.lot_number, i.serial_number, ${day('i.expiry_date')}, r.note, ${person('u')}) AS row
      FROM inbound_receipts r
      JOIN tenants t ON t.id = r.tenant_id
      JOIN orders o ON o.id = r.order_id AND o.tenant_id = r.tenant_id
      JOIN order_items oi ON oi.id = r.order_item_id AND oi.tenant_id = r.tenant_id
      JOIN products p ON p.id = oi.product_id AND p.tenant_id = oi.tenant_id
      LEFT JOIN inventory_items i ON i.id = r.inventory_item_id AND i.tenant_id = r.tenant_id
      LEFT JOIN users u ON u.id = r.performed_by AND u.tenant_id = r.tenant_id
      WHERE r.tenant_id = $1 AND o.warehouse_id = $2 AND ${within('r.created_at')}
      ORDER BY r.created_at DESC, r.id`,
  },
  shipments: {
    title: 'Отгрузка',
    period: true,
    header: [
      'Дата',
      'Заказ',
      'Клиент',
      'Отгружено, ед.',
      'Вид отгрузки',
      'Заказано всего, ед.',
      'Отобрано всего, ед.',
      'Статус заказа',
      'Подтверждён',
    ],
    dates: ['Дата', 'Подтверждён'],
    sql: `
      SELECT json_build_array(${time('s.created_at')}, o.order_number, o.customer_name, s.deducted,
               CASE WHEN s.partial THEN 'Частичная' ELSE 'Последняя' END, l.requested, l.picked,
               ${ORDER_STATUS}, ${time('o.confirmed_at')}) AS row
      FROM order_shipments s
      JOIN tenants t ON t.id = s.tenant_id
      JOIN orders o ON o.id = s.order_id AND o.tenant_id = s.tenant_id
      CROSS JOIN LATERAL (
        SELECT SUM(requested_quantity) AS requested, SUM(picked_quantity) AS picked
        FROM order_items WHERE order_id = o.id AND tenant_id = o.tenant_id
      ) l
      WHERE s.tenant_id = $1 AND o.warehouse_id = $2 AND ${within('s.created_at')}
      ORDER BY s.created_at DESC, s.id`,
  },
  counts: {
    title: 'Инвентаризация',
    period: true,
    header: [
      'Начата',
      'Статус',
      'Закрыта',
      'Зона',
      'Ячейка',
      'Артикул',
      'Товар',
      'Партия',
      'Серийный номер',
      'По учёту',
      'Подсчитано',
      'Расхождение',
      'Считал',
      'Время подсчёта',
    ],
    dates: ['Начата', 'Закрыта', 'Время подсчёта'],
    sql: `
      SELECT json_build_array(${time('s.created_at')},
               CASE s.status WHEN 'OPEN' THEN 'Открыта' WHEN 'CLOSED' THEN 'Закрыта' ELSE 'Отменена' END,
               ${time('s.closed_at')}, z.name, c.code, p.sku, p.name, i.lot_number, i.serial_number,
               l.expected_quantity, l.counted_quantity, l.counted_quantity - l.expected_quantity,
               ${person('u')}, ${time('l.counted_at')}) AS row
      FROM stock_counts s
      JOIN tenants t ON t.id = s.tenant_id
      JOIN stock_count_lines l ON l.count_id = s.id AND l.tenant_id = s.tenant_id
      JOIN inventory_items i ON i.id = l.inventory_item_id AND i.tenant_id = l.tenant_id
      JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
      LEFT JOIN cells c ON c.id = l.cell_id
      LEFT JOIN zones z ON z.id = c.zone_id
      LEFT JOIN users u ON u.id = l.counted_by AND u.tenant_id = l.tenant_id
      WHERE s.tenant_id = $1 AND s.warehouse_id = $2 AND ${within('s.created_at')}
      ORDER BY s.created_at DESC, s.id, c.code, p.sku, l.id`,
  },
  // Not "who made the mistake": the person is not known, only the pick it was found in.
  'pick-errors': {
    title: 'Ошибки комплектации',
    period: true,
    header: [
      'Зарегистрирована',
      'Заказ',
      'Артикул',
      'Товар',
      'Ошибка',
      'Когда выявлена',
      'Количество',
      'Отобрано',
      'Время отбора',
      'Ячейка',
      'Партия',
      'Примечание',
      'Зарегистрировал',
    ],
    dates: ['Зарегистрирована', 'Время отбора'],
    sql: `
      SELECT json_build_array(${time('e.created_at')}, o.order_number, p.sku, p.name,
               CASE e.type WHEN 'MIX_UP' THEN 'Пересорт' WHEN 'SHORTAGE' THEN 'Недовложение' WHEN 'SURPLUS' THEN 'Излишек'
                           WHEN 'WRONG_ITEM' THEN 'Неверный артикул' WHEN 'WRONG_LOT' THEN 'Неверная партия'
                           WHEN 'WRONG_SERIAL' THEN 'Неверный серийный номер' END,
               CASE e.stage WHEN 'AFTER_PICKING' THEN 'После комплектации' WHEN 'CONTROL' THEN 'При контроле'
                            WHEN 'AFTER_SHIPMENT' THEN 'После отгрузки' END,
               e.quantity, k.quantity, ${time('k.created_at')}, c.code, k.lot_number, e.note, ${person('u')}) AS row
      FROM pick_errors e
      JOIN tenants t ON t.id = e.tenant_id
      JOIN orders o ON o.id = e.order_id AND o.tenant_id = e.tenant_id
      JOIN order_picks k ON k.id = e.pick_id AND k.tenant_id = e.tenant_id
      JOIN order_items oi ON oi.id = e.order_item_id AND oi.tenant_id = e.tenant_id
      JOIN products p ON p.id = oi.product_id AND p.tenant_id = oi.tenant_id
      LEFT JOIN cells c ON c.id = k.cell_id
      LEFT JOIN users u ON u.id = e.registered_by AND u.tenant_id = e.tenant_id
      WHERE e.tenant_id = $1 AND o.warehouse_id = $2 AND ${within('e.created_at')}
      ORDER BY e.created_at DESC, e.id`,
  },
  // The rules of the employee card: the time runs from the start of the work, a few tasks give no average.
  employees: {
    title: 'Работа сотрудников',
    period: true,
    header: [
      'Сотрудник',
      'Выполнено заданий',
      'Сорвано',
      'Выполнено без срыва, %',
      'Среднее время, мин',
      'Медиана времени, мин',
    ],
    sql: `
      SELECT json_build_array(concat_ws(' ', u.first_name, u.last_name), s.done, s.failed,
                              ROUND(100.0 * s.done / (s.done + s.failed), 1),
                              CASE WHEN s.timed >= ${MIN_TIMED_TASKS} THEN ROUND(s.average::numeric, 1) END,
                              CASE WHEN s.timed >= ${MIN_TIMED_TASKS} THEN ROUND(s.median::numeric, 1) END) AS row
      FROM (
        SELECT k.assigned_to, COUNT(*) FILTER (WHERE k.status = 'COMPLETED') AS done,
               COUNT(*) FILTER (WHERE k.status = 'FAILED') AS failed,
               COUNT(m.minutes) AS timed, AVG(m.minutes) AS average,
               PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY m.minutes) AS median
        FROM tasks k JOIN tenants t ON t.id = k.tenant_id
        CROSS JOIN LATERAL (SELECT CASE WHEN k.status = 'COMPLETED' THEN ${taskMinutes('k')} END AS minutes) m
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
               AVG(EXTRACT(EPOCH FROM o.shipped_at - o.confirmed_at) / 3600)::numeric AS average,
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
               COUNT(*) FILTER (WHERE k.type = 'LOAD' AND k.status = 'COMPLETED') AS loaded,
               AVG((k.metadata->'loadingPlan'->>'volumePct')::numeric) FILTER (WHERE k.type = 'LOAD' AND k.status = 'COMPLETED') AS volume,
               COUNT(*) FILTER (WHERE k.metadata->>'source' = 'dynamic-slotting' AND k.status = 'COMPLETED') AS slotted,
               SUM((k.metadata->>'savedTravelM')::numeric) FILTER (WHERE k.metadata->>'source' = 'dynamic-slotting' AND k.status = 'COMPLETED') AS saved
        FROM tasks k JOIN tenants t ON t.id = k.tenant_id
        WHERE k.tenant_id = $1 AND k.warehouse_id = $2 AND k.status IN ('COMPLETED', 'FAILED') AND ${within(ENDED_AT)}
      ), refill AS (
        SELECT ${onTimePct('k')} AS pct FROM tasks k JOIN tenants t ON t.id = k.tenant_id
        WHERE k.tenant_id = $1 AND k.warehouse_id = $2 AND k.type = 'REPLENISH' AND ${within(ENDED_AT)}
      ), accuracy AS (${pickAccuracy(FROM, TO)}
      ), stock AS (${stockTurnover(FROM, TO)}
      ), staff AS (${staffLoad(FROM, TO)}
      ), cell AS (${CELL_USE}
      ), units AS (
        SELECT COALESCE(SUM(i.quantity), 0) AS total, COALESCE(SUM(i.reserved_quantity), 0) AS reserved,
               COALESCE(SUM(i.quantity) FILTER (WHERE i.expiry_date < (NOW() AT TIME ZONE t.time_zone)::date), 0) AS expired
        FROM inventory_items i JOIN tenants t ON t.id = i.tenant_id
        WHERE i.tenant_id = $1 AND i.warehouse_id = $2
      ), moved AS (
        SELECT COALESCE(SUM(m.quantity) FILTER (WHERE m.type = 'INBOUND'), 0) AS received,
               COALESCE(SUM(m.quantity) FILTER (WHERE m.type = 'OUTBOUND'), 0) AS issued
        FROM inventory_movements m JOIN tenants t ON t.id = m.tenant_id
        WHERE m.tenant_id = $1 AND m.warehouse_id = $2 AND m.status = 'COMPLETED' AND ${within(MOVED_AT)}
      )
      SELECT json_build_array(v.name, COALESCE(to_json(v.value), to_json('нет данных'::text)), v.unit) AS row
      FROM created, shipped, work, refill, accuracy, stock, staff, cell, units, moved, LATERAL (VALUES
        (1, 'Создано заказов', created.orders::numeric, 'шт.'),
        (2, 'Отгружено заказов', shipped.orders, 'шт.'),
        (3, 'Среднее время от подтверждения до отгрузки', ROUND(shipped.average, 1), 'ч'),
        (4, 'Медиана от подтверждения до отгрузки', ROUND(shipped.hours, 1), 'ч'),
        (5, 'Отобрано строк заказов', accuracy.lines, 'шт.'),
        (6, 'Из них с ошибкой комплектации', accuracy.wrong, 'шт.'),
        (7, 'Точность комплектации', accuracy.pct, '%'),
        (8, 'Успешность заданий на сборку', ROUND(100.0 * work.picked / NULLIF(work.picks, 0), 1), '%'),
        (9, 'Выполнено заданий', work.done, 'шт.'),
        (10, 'Сорвано заданий', work.failed, 'шт.'),
        (11, 'Загрузка персонала в сменах', staff.pct, '%'),
        (12, 'Выполнено пополнений', work.replenished, 'шт.'),
        (13, 'Пополнено до расчётного опустошения', refill.pct, '%'),
        (14, 'Выполнено перемещений по плану размещения', work.slotted, 'шт.'),
        (15, 'Расчётная экономия пробега', ROUND(COALESCE(work.saved, 0)), 'м'),
        (16, 'Выполнено погрузок', work.loaded, 'шт.'),
        (17, 'Средний занятый объём кузова', ROUND(work.volume, 1), '%'),
        (18, 'Принято товара', moved.received, 'ед.'),
        (19, 'Отпущено товара', moved.issued, 'ед.'),
        (20, 'Оборачиваемость запасов за период', stock.turnover, 'раз'),
        (21, 'Занято ячеек сейчас', cell.utilization_pct, '%'),
        (22, 'Остаток сейчас', units.total, 'ед.'),
        (23, 'В резерве сейчас', units.reserved, 'ед.'),
        (24, 'Доступно сейчас', units.total - units.reserved, 'ед.'),
        (25, 'Просрочено сейчас', units.expired, 'ед.')
      ) AS v(n, name, value, unit)
      WHERE EXISTS (SELECT 1 FROM warehouses w WHERE w.id = $2 AND w.tenant_id = $1)
      ORDER BY v.n`,
  },
  optimization: {
    title: 'Результаты оптимизации',
    period: true,
    header: [
      'Завершено',
      'Модуль',
      'Задание',
      'Итог',
      'Количество',
      'Срок',
      'В срок',
      'Время, мин',
      'Экономия пробега, м',
      'Занято объёма кузова, %',
      'Исполнитель',
    ],
    dates: ['Завершено', 'Срок'],
    sql: `
      SELECT json_build_array(${time(ENDED_AT)},
               CASE k.type WHEN 'REPLENISH' THEN 'Пополнение' WHEN 'LOAD' THEN 'Погрузка' ELSE 'Размещение' END,
               k.title, CASE k.status WHEN 'COMPLETED' THEN 'Выполнено' ELSE 'Сорвано' END, k.quantity,
               ${time('k.due_at')},
               CASE WHEN k.due_at IS NOT NULL THEN
                 CASE WHEN k.status = 'COMPLETED' AND k.completed_at <= k.due_at THEN 'Да' ELSE 'Нет' END END,
               ROUND(${taskMinutes('k')}, 1),
               ROUND((k.metadata->>'savedTravelM')::numeric, 1), ROUND((k.metadata->'loadingPlan'->>'volumePct')::numeric, 1),
               ${person('u')}) AS row
      FROM tasks k
      JOIN tenants t ON t.id = k.tenant_id
      LEFT JOIN users u ON u.id = k.assigned_to AND u.tenant_id = k.tenant_id
      WHERE k.tenant_id = $1 AND k.warehouse_id = $2 AND k.status IN ('COMPLETED', 'FAILED') AND ${within(ENDED_AT)}
        AND (k.type IN ('REPLENISH', 'LOAD') OR (k.type = 'TRANSFER' AND k.metadata->>'source' = 'dynamic-slotting'))
      ORDER BY ${ENDED_AT} DESC, k.id`,
  },
};

export function isDay(value: string | undefined): value is string {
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
    const { title, header, dates = [], sql, period } = REPORTS[kind];
    if (period && (!isDay(from) || !isDay(to) || from > to)) {
      throw AppException.unprocessable('Укажите период: дата начала не позже даты окончания');
    }
    const params = period ? [tenantId, warehouseId, from, to] : [tenantId, warehouseId];
    const [found, [clock]] = (await Promise.all([
      this.dataSource.query(`${sql} LIMIT ${maxRows + 1}`, params),
      this.dataSource.query(
        `SELECT t.time_zone AS "timeZone", ${time('NOW()')} AS "generatedAt" FROM tenants t WHERE t.id = $1`,
        [tenantId],
      ),
    ])) as [
      Array<{ row: ReportDto['rows'][number] }>,
      Array<Pick<ReportDto, 'timeZone' | 'generatedAt'>>,
    ];
    if (found.length > maxRows) {
      throw AppException.unprocessable(
        `В отчёте больше ${maxRows} строк.${period ? ' Выберите период короче' : ''}`,
      );
    }
    return {
      title,
      header,
      rows: found.map((f) => f.row),
      dates: dates.map((name) => header.indexOf(name)),
      ...clock,
    };
  }
}
