import { Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { v4 as uuidv4 } from 'uuid';
import { EventBusService } from '../../../../infrastructure/event-bus/event-bus.service';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { rowsOf } from '../../../../shared/database/rows-of';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import { OrderItem, OrderItemStatus } from '../../domain/entities/order-item.entity';
import {
  Order,
  OrderStatus,
  OrderType,
  STATUS_TRANSITIONS,
  TERMINAL_STATUSES,
} from '../../domain/entities/order.entity';
import { OrderItemRepository } from '../../infrastructure/repositories/order-item.repository';
import { OrderFilters, OrderRepository } from '../../infrastructure/repositories/order.repository';
import { AddOrderItemDto } from '../dto/add-order-item.dto';
import { CreateOrderDto } from '../dto/create-order.dto';
import { PickErrorsDto, RegisterPickErrorDto } from '../dto/pick-error.dto';
import { UpdateOrderDto } from '../dto/update-order.dto';
import {
  OrderItemResponseDto,
  OrderLineProductDto,
  OrderReceiptDto,
  OrderResponseDto,
} from '../dto/order-response.dto';
import { includesTerm, sliceList } from '../../../inventory/application/services/movement-page';
import { Sql } from '../../../inventory/application/services/stock-move';
import {
  applyPlace,
  applyReceipt,
  ReceiptResult,
} from '../../../inventory/application/services/receive-stock';
import { applyPick, applyShip } from './fulfill-stock';
import { applyCancel, applyCloseRemainder, applyConfirm, applyCreateOrder } from './order-commands';
import {
  assertNotBeingLoaded,
  cancelOrderTasks,
  createOrderTasks,
  createPutAwayTask,
  lockItemTasks,
  lockOrderTasks,
  syncItemTasks,
  syncOrderTasks,
} from '../../../tasks/application/services/order-tasks';

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly orderRepository: OrderRepository,
    private readonly orderItemRepository: OrderItemRepository,
    private readonly eventBus: EventBusService,
    private readonly scope: CommandScopeService,
    private readonly dataSource: DataSource,
  ) {}

  // ── Queries ──────────────────────────────────────────────────────────────────

  async listOrders(
    tenantId: string,
    filters: OrderFilters = {},
  ): Promise<{ items: OrderResponseDto[]; nextCursor: string | null }> {
    const orders = await this.orderRepository.findAllByTenant(tenantId, filters);
    const mapped = orders.map((order) => this.toOrderResponse(order));
    try {
      return sliceList(mapped, filters, (order) =>
        includesTerm(filters.search, [order.orderNumber, order.customerName]),
      );
    } catch {
      throw AppException.unprocessable('Invalid list cursor');
    }
  }

  async getOrder(tenantId: string, orderId: string): Promise<OrderResponseDto> {
    const order = await this.orderRepository.findById(orderId, tenantId);
    if (!order) throw AppException.notFound('Order', orderId);
    const shipped: Array<{ itemId: string; units: number }> = await this.dataSource.query(
      `SELECT order_item_id AS "itemId", SUM(shipped_quantity)::int AS units
       FROM order_picks WHERE tenant_id = $1 AND order_id = $2 GROUP BY order_item_id`,
      [tenantId, orderId],
    );
    const units = new Map(shipped.map((row) => [row.itemId, row.units]));
    const response = this.toOrderResponse(order);
    return {
      ...response,
      items: response.items?.map((item) => ({
        ...item,
        shippedQuantity: units.get(item.id) ?? 0,
      })),
    };
  }

  /** Every receipt of a supply, with the shortage or surplus it left. A refusal has accepted 0 and a note. */
  async listReceipts(tenantId: string, orderId: string): Promise<OrderReceiptDto[]> {
    await this.requireOrder(tenantId, orderId);
    return this.dataSource.query(
      `SELECT r.id, r.order_item_id AS "orderItemId", p.sku, p.name AS "productName",
              r.expected_quantity AS "expectedQuantity", r.accepted, r.discrepancy, r.closes_line AS "closesLine",
              r.note, r.created_at AS "createdAt",
              NULLIF(concat_ws(' ', u.first_name, u.last_name), '') AS "performedByName",
              i.lot_number AS "lotNumber", i.serial_number AS "serialNumber", i.expiry_date::text AS "expiryDate"
       FROM inbound_receipts r
       JOIN order_items oi ON oi.id = r.order_item_id AND oi.tenant_id = r.tenant_id
       JOIN products p ON p.id = oi.product_id AND p.tenant_id = oi.tenant_id
       LEFT JOIN users u ON u.id = r.performed_by AND u.tenant_id = r.tenant_id
       LEFT JOIN inventory_items i ON i.id = r.inventory_item_id AND i.tenant_id = r.tenant_id
       WHERE r.tenant_id = $1 AND r.order_id = $2
       ORDER BY r.created_at NULLS FIRST, r.id`,
      [tenantId, orderId],
    );
  }

  /** What was picked for the order and the mistakes found in it later. */
  async listPickErrors(tenantId: string, orderId: string): Promise<PickErrorsDto> {
    await this.requireOrder(tenantId, orderId);
    const [picks, errors] = await Promise.all([
      this.dataSource.query(
        // A pick made by a task has the id of the command that completed the task.
        `SELECT k.id, k.order_item_id AS "orderItemId", p.sku, p.name AS "productName", k.quantity,
                k.shipped_quantity AS "shippedQuantity", c.code AS "cellCode", k.lot_number AS "lotNumber",
                i.serial_number AS "serialNumber", f.task_id AS "taskId", k.created_at AS "createdAt"
         FROM order_picks k
         JOIN order_items oi ON oi.id = k.order_item_id AND oi.tenant_id = k.tenant_id
         JOIN products p ON p.id = oi.product_id AND p.tenant_id = oi.tenant_id
         JOIN inventory_items i ON i.id = k.inventory_item_id AND i.tenant_id = k.tenant_id
         LEFT JOIN cells c ON c.id = k.cell_id AND c.tenant_id = k.tenant_id
         LEFT JOIN task_effects f ON f.id = k.id AND f.tenant_id = k.tenant_id
         WHERE k.tenant_id = $1 AND k.order_id = $2
         ORDER BY k.created_at, k.id`,
        [tenantId, orderId],
      ),
      this.dataSource.query(
        `SELECT e.id, e.order_item_id AS "orderItemId", e.pick_id AS "pickId", p.sku, p.name AS "productName",
                e.type, e.stage, e.quantity, e.note, e.created_at AS "createdAt",
                NULLIF(concat_ws(' ', u.first_name, u.last_name), '') AS "registeredByName"
         FROM pick_errors e
         JOIN order_items oi ON oi.id = e.order_item_id AND oi.tenant_id = e.tenant_id
         JOIN products p ON p.id = oi.product_id AND p.tenant_id = oi.tenant_id
         LEFT JOIN users u ON u.id = e.registered_by AND u.tenant_id = e.tenant_id
         WHERE e.tenant_id = $1 AND e.order_id = $2
         ORDER BY e.created_at, e.id`,
        [tenantId, orderId],
      ),
    ]);
    return { picks, errors };
  }

  /** Records a mistake for the accuracy figures. Stock stays as it is: an adjustment corrects it. */
  async registerPickError(
    tenantId: string,
    orderId: string,
    dto: RegisterPickErrorDto,
    userId: string,
  ): Promise<PickErrorsDto> {
    const [pick]: Array<{ quantity: number; shipped: number }> = await this.dataSource.query(
      `SELECT quantity, shipped_quantity AS shipped FROM order_picks
       WHERE id = $1 AND tenant_id = $2 AND order_id = $3`,
      [dto.pickId, tenantId, orderId],
    );
    if (!pick) throw AppException.unprocessable('В этом заказе нет такого отбора');
    if (dto.stage === 'AFTER_SHIPMENT' && pick.shipped < 1) {
      throw AppException.unprocessable('Этот отбор ещё не отгружен: выберите другой момент');
    }
    if (dto.type !== 'SURPLUS' && dto.quantity > pick.quantity) {
      throw AppException.unprocessable('Ошибка не может быть больше отобранного количества');
    }
    const saved = rowsOf(
      await this.dataSource.query(
        `INSERT INTO pick_errors (tenant_id, order_id, order_item_id, pick_id, type, stage, quantity, note, registered_by)
         SELECT tenant_id, order_id, order_item_id, id, $3, $4, $5, $6, $7
         FROM order_picks WHERE id = $1 AND tenant_id = $2
         ON CONFLICT (tenant_id, order_item_id, type) DO NOTHING
         RETURNING id`,
        [dto.pickId, tenantId, dto.type, dto.stage, dto.quantity, dto.note?.trim() || null, userId],
      ),
    );
    if (!saved.length) {
      throw AppException.conflict('Такая ошибка по этой строке заказа уже зарегистрирована');
    }
    return this.listPickErrors(tenantId, orderId);
  }

  // ── Commands ─────────────────────────────────────────────────────────────────

  /** `userId` is null for an order from an external system. */
  async createOrder(
    tenantId: string,
    userId: string | null,
    dto: CreateOrderDto,
  ): Promise<OrderResponseDto> {
    await this.scope.assertCommand({
      tenantId,
      warehouseId: dto.warehouseId,
      productIds: dto.items?.map((item) => item.productId),
      assigneeId: userId ?? undefined,
    });
    const orderNumber = dto.orderNumber?.toUpperCase() ?? this.generateOrderNumber(dto.type);

    const exists = await this.orderRepository.existsByOrderNumber(orderNumber, tenantId);
    if (exists) {
      throw AppException.conflict(`Order number "${orderNumber}" already exists`);
    }

    const order = Object.assign(new Order(), {
      tenantId,
      warehouseId: dto.warehouseId,
      orderNumber,
      type: dto.type ?? OrderType.OUTBOUND,
      status: OrderStatus.DRAFT,
      customerName: dto.customerName ?? null,
      customerEmail: dto.customerEmail ?? null,
      customerPhone: dto.customerPhone ?? null,
      shippingAddress: dto.shippingAddress ?? null,
      notes: dto.notes ?? null,
      priority: dto.priority ?? 5,
      expectedAt: dto.expectedAt ? new Date(dto.expectedAt) : null,
      confirmedAt: null,
      shippedAt: null,
      deliveredAt: null,
      cancelledAt: null,
      createdBy: userId,
      confirmedBy: null,
      metadata: {},
    });

    const saved = await this.dataSource.transaction(async (manager) => {
      const created = await applyCreateOrder(sqlOf(manager), {
        id: order.id ?? uuidv4(),
        tenantId,
        warehouseId: dto.warehouseId,
        orderNumber,
        type: order.type,
        createdBy: userId,
        lines: (dto.items ?? []).map((item) => ({
          id: uuidv4(),
          productId: item.productId,
          requestedQuantity: item.requestedQuantity,
          notes: item.notes ?? null,
        })),
      });
      await manager.query(
        `UPDATE orders SET customer_name = $3, customer_email = $4, customer_phone = $5,
                shipping_address = $6::jsonb, notes = $7, priority = $8, expected_at = $9
         WHERE id = $1 AND tenant_id = $2`,
        [
          created.id,
          tenantId,
          order.customerName,
          order.customerEmail,
          order.customerPhone,
          order.shippingAddress && JSON.stringify(order.shippingAddress),
          order.notes,
          order.priority,
          order.expectedAt,
        ],
      );
      return created;
    });

    this.logger.log(`Order "${saved.orderNumber}" created for tenant ${tenantId}`);

    void this.eventBus.publish({
      eventName: 'order.created',
      occurredAt: new Date(),
      aggregateId: saved.id,
      tenantId,
      payload: { orderId: saved.id, orderNumber: saved.orderNumber, type: saved.type },
    });

    return this.toOrderResponse((await this.orderRepository.findById(saved.id, tenantId)) as Order);
  }

  async updateOrder(
    tenantId: string,
    orderId: string,
    dto: UpdateOrderDto,
  ): Promise<OrderResponseDto> {
    const order = await this.requireOrder(tenantId, orderId);

    if (order.status !== OrderStatus.DRAFT) {
      throw AppException.unprocessable('Order can only be updated while in DRAFT status');
    }

    if (dto.orderNumber !== undefined) {
      const sku = dto.orderNumber.toUpperCase();
      const conflict = await this.orderRepository.existsByOrderNumber(sku, tenantId, orderId);
      if (conflict) throw AppException.conflict(`Order number "${sku}" is already taken`);
      order.orderNumber = sku;
    }

    if (dto.type !== undefined) order.type = dto.type;
    if (dto.customerName !== undefined) order.customerName = dto.customerName ?? null;
    if (dto.customerEmail !== undefined) order.customerEmail = dto.customerEmail ?? null;
    if (dto.customerPhone !== undefined) order.customerPhone = dto.customerPhone ?? null;
    if (dto.shippingAddress !== undefined) order.shippingAddress = dto.shippingAddress ?? null;
    if (dto.notes !== undefined) order.notes = dto.notes ?? null;
    if (dto.priority !== undefined) order.priority = dto.priority;
    if (dto.expectedAt !== undefined)
      order.expectedAt = dto.expectedAt ? new Date(dto.expectedAt) : null;

    return this.toOrderResponse(
      await this.dataSource.transaction(async (manager) => {
        await lockDraft(manager, order, 'Order can only be updated while in DRAFT status');
        return manager.getRepository(Order).save(order);
      }),
    );
  }

  async addItem(
    tenantId: string,
    orderId: string,
    dto: AddOrderItemDto,
  ): Promise<OrderItemResponseDto> {
    const order = await this.requireOrder(tenantId, orderId);
    await this.scope.assertCommand({
      tenantId,
      warehouseId: order.warehouseId,
      productIds: [dto.productId],
    });

    if (order.status !== OrderStatus.DRAFT) {
      throw AppException.unprocessable(
        'Items can only be added while the order is in DRAFT status',
      );
    }

    const item = Object.assign(new OrderItem(), {
      tenantId,
      orderId,
      productId: dto.productId,
      inventoryItemId: null,
      status: OrderItemStatus.PENDING,
      requestedQuantity: dto.requestedQuantity,
      allocatedQuantity: 0,
      pickedQuantity: 0,
      unitPrice: null,
      notes: dto.notes ?? null,
    });
    if (!Number.isInteger(dto.requestedQuantity) || dto.requestedQuantity < 1) {
      throw AppException.unprocessable('Order line quantity must be a positive integer');
    }

    return this.toItemResponse(
      await this.dataSource.transaction(async (manager) => {
        await lockDraft(
          manager,
          order,
          'Items can only be added while the order is in DRAFT status',
        );
        return manager.getRepository(OrderItem).save(item);
      }),
    );
  }

  async removeItem(tenantId: string, orderId: string, itemId: string): Promise<void> {
    const order = await this.requireOrder(tenantId, orderId);

    if (order.status !== OrderStatus.DRAFT) {
      throw AppException.unprocessable(
        'Items can only be removed while the order is in DRAFT status',
      );
    }

    const item = await this.orderItemRepository.findById(itemId, tenantId);
    if (!item || item.orderId !== orderId) {
      throw AppException.notFound('OrderItem', itemId);
    }

    await this.dataSource.transaction(async (manager) => {
      await lockDraft(
        manager,
        order,
        'Items can only be removed while the order is in DRAFT status',
      );
      await manager.getRepository(OrderItem).delete({ id: itemId, tenantId });
    });
  }

  // ── Status transitions ────────────────────────────────────────────────────────

  async transitionStatus(
    tenantId: string,
    orderId: string,
    targetStatus: OrderStatus,
    userId?: string,
  ): Promise<OrderResponseDto> {
    const order = await this.requireOrder(tenantId, orderId);

    if (TERMINAL_STATUSES.has(order.status)) {
      throw AppException.unprocessable(
        `Order is in terminal status "${order.status}" and cannot be transitioned`,
      );
    }

    const allowed = STATUS_TRANSITIONS[order.status];
    if (!allowed.includes(targetStatus)) {
      throw AppException.unprocessable(
        `Cannot transition order from "${order.status}" to "${targetStatus}"`,
      );
    }

    // Shipping must reduce stock. Only shipOrder (commandId) does that, so the generic path must not set SHIPPED.
    if (targetStatus === OrderStatus.SHIPPED) {
      throw AppException.unprocessable('Shipping requires a shipment command with commandId');
    }

    // PICKED means every line is fully picked. Only the pick command can establish that.
    if (targetStatus === OrderStatus.PICKED) {
      throw AppException.unprocessable('PICKED is set by the pick command when all lines are full');
    }

    if (targetStatus === OrderStatus.CONFIRMED) {
      if (!order.items?.length) throw AppException.unprocessable('Empty order cannot be confirmed');
      await this.dataSource.transaction(async (manager) => {
        await applyConfirm(sqlOf(manager), { tenantId, orderId, policy: 'FEFO' });
        await createOrderTasks(sqlOf(manager), { tenantId, orderId });
      });
      const saved = await this.requireOrder(tenantId, orderId);
      this.publishStatus(tenantId, saved, targetStatus, userId);
      return this.toOrderResponse(saved);
    }

    if (targetStatus === OrderStatus.CANCELLED) {
      await this.dataSource.transaction(async (manager) => {
        await lockOrderTasks(sqlOf(manager), tenantId, orderId);
        await assertNotBeingLoaded(sqlOf(manager), tenantId, orderId);
        await applyCancel(sqlOf(manager), { tenantId, orderId });
        await syncOrderTasks(sqlOf(manager), { tenantId, orderId, performedBy: userId ?? null });
      });
      const saved = await this.requireOrder(tenantId, orderId);
      this.publishStatus(tenantId, saved, targetStatus, userId);
      return this.toOrderResponse(saved);
    }

    const now = new Date();
    // Only from the status that was checked above: a scan or a cancellation may have come in between.
    const changed = rowsOf(
      await this.dataSource.query(
        `UPDATE orders SET status = $3, delivered_at = COALESCE($5::timestamptz, delivered_at)
         WHERE id = $1 AND tenant_id = $2 AND status = $4 RETURNING id`,
        [
          orderId,
          tenantId,
          targetStatus,
          order.status,
          targetStatus === OrderStatus.DELIVERED ? now : null,
        ],
      ),
    );
    if (!changed.length) throw AppException.conflict('Order changed since it was read');
    const saved = await this.requireOrder(tenantId, orderId);

    this.logger.log(
      `Order "${saved.orderNumber}" transitioned to ${targetStatus} (tenant=${tenantId})`,
    );

    const eventTypeMap: Partial<Record<OrderStatus, string>> = {
      [OrderStatus.CONFIRMED]: 'order.confirmed',
      [OrderStatus.SHIPPED]: 'order.shipped',
      [OrderStatus.DELIVERED]: 'order.delivered',
      [OrderStatus.CANCELLED]: 'order.cancelled',
    };

    const eventType = eventTypeMap[targetStatus];
    if (eventType) {
      void this.eventBus.publish({
        eventName: eventType,
        occurredAt: now,
        aggregateId: saved.id,
        tenantId,
        payload: {
          orderId: saved.id,
          orderNumber: saved.orderNumber,
          status: targetStatus,
          performedBy: userId ?? null,
        },
      });
    }

    return this.toOrderResponse(saved);
  }

  /** A partly received supply or a partly shipped order: the rest will not come or leave. */
  async closeRemainder(
    tenantId: string,
    orderId: string,
    performedBy: string,
  ): Promise<OrderResponseDto> {
    const status = await this.dataSource.transaction(async (manager) => {
      const sql = sqlOf(manager);
      await lockOrderTasks(sql, tenantId, orderId);
      await assertNotBeingLoaded(sql, tenantId, orderId);
      const closed = await applyCloseRemainder(sql, { tenantId, orderId, performedBy });
      await cancelOrderTasks(sql, { tenantId, orderId });
      return closed;
    });
    const saved = await this.requireOrder(tenantId, orderId);
    this.publishStatus(tenantId, saved, status, performedBy);
    return this.toOrderResponse(saved);
  }

  async receiveLine(
    tenantId: string,
    orderId: string,
    orderItemId: string,
    input: {
      commandId: string;
      warehouseId: string;
      actualQuantity: number;
      lotNumber?: string | null;
      expiryDate?: string | null;
      serialNumber?: string | null;
      /** Nothing more will come on this line: its receiving task closes with the shortage. */
      closeLine?: boolean;
      performedBy: string;
    },
  ): Promise<ReceiptResult> {
    return this.dataSource.transaction(async (manager) => {
      const sql = sqlOf(manager);
      const receipt = await applyReceipt(sql, { ...input, tenantId, orderId, orderItemId });
      if (receipt.accepted > 0 && receipt.inventoryItemId) {
        await createPutAwayTask(sql, {
          tenantId,
          orderId,
          inventoryItemId: receipt.inventoryItemId,
          quantity: receipt.accepted,
        });
      }
      await syncOrderTasks(sql, { tenantId, orderId, performedBy: input.performedBy });
      return receipt;
    });
  }

  async placeReceipt(
    tenantId: string,
    warehouseId: string,
    inventoryItemId: string,
    cellId: string,
    performedBy: string,
  ): Promise<{ quantity: number; cellId: string }> {
    return this.dataSource.transaction(async (manager) => {
      const sql = sqlOf(manager);
      await lockItemTasks(sql, tenantId, inventoryItemId);
      const placed = await applyPlace(sql, {
        tenantId,
        warehouseId,
        inventoryItemId,
        cellId,
        performedBy,
      });
      await syncItemTasks(sql, { tenantId, inventoryItemId, performedBy });
      return placed;
    });
  }

  async pickLine(
    tenantId: string,
    orderId: string,
    input: {
      commandId: string;
      barcode: string;
      quantity: number;
      orderItemId?: string | null;
      inventoryItemId?: string | null;
      cellId?: string | null;
      lotNumber?: string | null;
      performedBy: string;
    },
  ) {
    return this.dataSource.transaction(async (manager) => {
      await lockOrderTasks(sqlOf(manager), tenantId, orderId);
      const pick = await applyPick(sqlOf(manager), { ...input, tenantId, orderId });
      if (pick.quantity > 0) {
        await syncOrderTasks(sqlOf(manager), {
          tenantId,
          orderId,
          performedBy: input.performedBy,
          inventoryItemId: pick.inventoryItemId,
        });
      }
      return pick;
    });
  }

  async shipOrder(
    tenantId: string,
    orderId: string,
    input: {
      commandId: string;
      allowPartial: boolean;
      performedBy: string;
      quantity?: number | null;
    },
  ) {
    const shipment = await this.dataSource.transaction(async (manager) => {
      await lockOrderTasks(sqlOf(manager), tenantId, orderId);
      const result = await applyShip(sqlOf(manager), { ...input, tenantId, orderId });
      // A repeat of a finished shipment deducts nothing and gets its answer.
      if (result.deducted > 0) {
        await assertNotBeingLoaded(sqlOf(manager), tenantId, orderId);
        await syncOrderTasks(sqlOf(manager), { tenantId, orderId, performedBy: input.performedBy });
      }
      return result;
    });
    if (shipment.deducted > 0 && shipment.status === 'SHIPPED') {
      const saved = await this.orderRepository.findById(orderId, tenantId);
      if (saved) this.publishStatus(tenantId, saved, OrderStatus.SHIPPED, input.performedBy);
    }
    return shipment;
  }

  // ── Helpers ───────────────────────────────────────────────────────────────────

  private publishStatus(
    tenantId: string,
    saved: Order,
    targetStatus: OrderStatus,
    userId?: string,
  ): void {
    const eventTypeMap: Partial<Record<OrderStatus, string>> = {
      [OrderStatus.CONFIRMED]: 'order.confirmed',
      [OrderStatus.SHIPPED]: 'order.shipped',
      [OrderStatus.DELIVERED]: 'order.delivered',
      [OrderStatus.CANCELLED]: 'order.cancelled',
    };
    const eventType = eventTypeMap[targetStatus];
    if (!eventType) return;
    void this.eventBus.publish({
      eventName: eventType,
      occurredAt: new Date(),
      aggregateId: saved.id,
      tenantId,
      payload: {
        orderId: saved.id,
        orderNumber: saved.orderNumber,
        status: targetStatus,
        performedBy: userId ?? null,
      },
    });
  }

  private async requireOrder(tenantId: string, orderId: string): Promise<Order> {
    const order = await this.orderRepository.findById(orderId, tenantId);
    if (!order) throw AppException.notFound('Order', orderId);
    return order;
  }

  private generateOrderNumber(type?: OrderType): string {
    const prefix = type === OrderType.INBOUND ? 'PO' : type === OrderType.RETURN ? 'RT' : 'SO';
    const shortId = uuidv4().replace(/-/g, '').substring(0, 8).toUpperCase();
    return `${prefix}-${shortId}`;
  }

  // ── Mappers ───────────────────────────────────────────────────────────────────

  private toOrderResponse(order: Order): OrderResponseDto {
    return {
      id: order.id,
      tenantId: order.tenantId,
      warehouseId: order.warehouseId,
      orderNumber: order.orderNumber,
      type: order.type,
      status: order.status,
      customerName: order.customerName,
      customerEmail: order.customerEmail,
      customerPhone: order.customerPhone,
      shippingAddress: order.shippingAddress,
      notes: order.notes,
      priority: order.priority,
      expectedAt: order.expectedAt,
      confirmedAt: order.confirmedAt,
      shippedAt: order.shippedAt,
      deliveredAt: order.deliveredAt,
      cancelledAt: order.cancelledAt,
      createdBy: order.createdBy,
      confirmedBy: order.confirmedBy,
      metadata: order.metadata,
      items: order.items?.map(this.toItemResponse),
      createdAt: order.createdAt,
      updatedAt: order.updatedAt,
    };
  }

  private toItemResponse(item: OrderItem): OrderItemResponseDto {
    return {
      id: item.id,
      tenantId: item.tenantId,
      orderId: item.orderId,
      productId: item.productId,
      inventoryItemId: item.inventoryItemId,
      status: item.status,
      requestedQuantity: item.requestedQuantity,
      allocatedQuantity: item.allocatedQuantity,
      pickedQuantity: item.pickedQuantity,
      unitPrice: item.unitPrice,
      notes: item.notes,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      product: lineProduct(item),
    };
  }
}

function sqlOf(manager: { query: (text: string, params?: unknown[]) => Promise<unknown> }): Sql {
  return {
    async query(text, params) {
      return rowsOf(await manager.query(text, params));
    },
  };
}

/**
 * The status was read before this transaction. Without the lock a confirmation in between would get a line with
 * no reserve, or its status would be written back to DRAFT and the goods reserved twice. The lock is an update:
 * changed lines are a change of the order, and the exchange feed finds it by `updated_at`.
 */
async function lockDraft(manager: EntityManager, order: Order, refusal: string): Promise<void> {
  const [row] = rowsOf(
    await manager.query(
      `UPDATE orders SET updated_at = now() WHERE id = $1 AND tenant_id = $2 RETURNING status`,
      [order.id, order.tenantId],
    ),
  ) as Array<{ status: string }>;
  if (row?.status !== OrderStatus.DRAFT) throw AppException.unprocessable(refusal);
}

function lineProduct(item: OrderItem): OrderLineProductDto | undefined {
  if (!item.product) return undefined;
  return {
    id: item.product.id,
    sku: item.product.sku,
    name: item.product.name,
    barcode: item.product.barcode,
  };
}
