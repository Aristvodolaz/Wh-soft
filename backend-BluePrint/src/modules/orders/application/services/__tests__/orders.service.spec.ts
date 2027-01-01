import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { EventBusService } from '../../../../../infrastructure/event-bus/event-bus.service';
import { CommandScopeService } from '../../../../../shared/tenant/command-scope.service';
import { AppException } from '../../../../../shared/exceptions/app.exception';
import { OrderItem, OrderItemStatus } from '../../../domain/entities/order-item.entity';
import { Order, OrderStatus, OrderType } from '../../../domain/entities/order.entity';
import { OrderItemRepository } from '../../../infrastructure/repositories/order-item.repository';
import { OrderRepository } from '../../../infrastructure/repositories/order.repository';
import { OrdersService } from '../orders.service';

// ── helpers ───────────────────────────────────────────────────────────────────

const TENANT = 'tenant-uuid';
const WH_ID = 'wh-uuid';
const ORDER_ID = 'order-uuid';
const USER_ID = 'user-uuid';
const PRODUCT_ID = 'product-uuid';
const ITEM_ID = 'item-uuid';

const makeOrder = (overrides: Partial<Order> = {}): Order =>
  Object.assign(new Order(), {
    id: ORDER_ID,
    tenantId: TENANT,
    warehouseId: WH_ID,
    orderNumber: 'SO-00000001',
    type: OrderType.OUTBOUND,
    status: OrderStatus.DRAFT,
    customerName: null,
    customerEmail: null,
    customerPhone: null,
    shippingAddress: null,
    notes: null,
    priority: 5,
    expectedAt: null,
    confirmedAt: null,
    shippedAt: null,
    deliveredAt: null,
    cancelledAt: null,
    createdBy: USER_ID,
    confirmedBy: null,
    metadata: {},
    items: [],
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

const makeItem = (overrides: Partial<OrderItem> = {}): OrderItem =>
  Object.assign(new OrderItem(), {
    id: ITEM_ID,
    tenantId: TENANT,
    orderId: ORDER_ID,
    productId: PRODUCT_ID,
    inventoryItemId: null,
    status: OrderItemStatus.PENDING,
    requestedQuantity: 5,
    allocatedQuantity: 0,
    pickedQuantity: 0,
    unitPrice: null,
    notes: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

// ── suite ─────────────────────────────────────────────────────────────────────

describe('OrdersService', () => {
  let service: OrdersService;
  let orderRepository: jest.Mocked<OrderRepository>;
  let orderItemRepository: jest.Mocked<OrderItemRepository>;
  let eventBus: jest.Mocked<EventBusService>;
  /** The status under the row lock, which may differ from the one read before. */
  let lockedStatus: OrderStatus;

  beforeEach(async () => {
    lockedStatus = OrderStatus.DRAFT;
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrdersService,
        {
          provide: OrderRepository,
          useValue: {
            findAllByTenant: jest.fn(),
            findById: jest.fn(),
            existsByOrderNumber: jest.fn(),
            save: jest.fn(),
          },
        },
        {
          provide: OrderItemRepository,
          useValue: {
            findByOrder: jest.fn(),
            findById: jest.fn(),
            save: jest.fn(),
            delete: jest.fn(),
          },
        },
        {
          provide: EventBusService,
          useValue: { publish: jest.fn() },
        },
        {
          provide: CommandScopeService,
          useValue: { assertCommand: jest.fn().mockResolvedValue(undefined) },
        },
        {
          provide: DataSource,
          useValue: {
            query: async () => [{ itemId: ITEM_ID, units: 3 }],
            transaction: (
              work: (manager: {
                getRepository: (entity: { name: string }) => { save: jest.Mock };
                query: (text: string, params?: unknown[]) => Promise<unknown[]>;
              }) => Promise<unknown>,
            ) =>
              work({
                getRepository: (entity) =>
                  (entity.name === 'OrderItem' ? orderItemRepository : orderRepository) as never,
                query: async (text: string, params?: unknown[]) => {
                  if (text.includes('FROM products')) {
                    if (params?.[0] === 'missing-product') return [];
                    return [{ id: params?.[0], is_active: true }];
                  }
                  if (text.includes('UPDATE orders SET updated_at'))
                    return [{ status: lockedStatus }];
                  if (text.includes('INSERT INTO orders')) return [{ id: ORDER_ID }];
                  if (text.includes('INSERT INTO order_items')) return [{ id: ITEM_ID }];
                  return [];
                },
              }),
          },
        },
      ],
    }).compile();

    service = module.get<OrdersService>(OrdersService);
    orderRepository = module.get(OrderRepository);
    orderItemRepository = module.get(OrderItemRepository);
    eventBus = module.get(EventBusService);
  });

  // ── createOrder ──────────────────────────────────────────────────────────────

  describe('createOrder', () => {
    it('creates an order with auto-generated number when none provided', async () => {
      orderRepository.existsByOrderNumber.mockResolvedValueOnce(false);
      const saved = makeOrder();
      orderRepository.save.mockResolvedValueOnce(saved);
      orderRepository.findById.mockResolvedValueOnce(saved);

      const result = await service.createOrder(TENANT, USER_ID, {
        warehouseId: WH_ID,
      });

      expect(result.status).toBe(OrderStatus.DRAFT);
      expect(result.createdBy).toBe(USER_ID);
      expect(eventBus.publish).toHaveBeenCalledWith(
        expect.objectContaining({ eventName: 'order.created' }),
      );
    });

    it('throws 409 when order number already exists', async () => {
      orderRepository.existsByOrderNumber.mockResolvedValueOnce(true);
      await expect(
        service.createOrder(TENANT, USER_ID, { warehouseId: WH_ID, orderNumber: 'SO-DUP' }),
      ).rejects.toThrow(AppException);
    });

    it('uses provided order number (uppercased)', async () => {
      orderRepository.existsByOrderNumber.mockResolvedValueOnce(false);
      const saved = makeOrder({ orderNumber: 'SO-CUSTOM' });
      orderRepository.save.mockResolvedValueOnce(saved);
      orderRepository.findById.mockResolvedValueOnce(saved);

      await service.createOrder(TENANT, USER_ID, {
        warehouseId: WH_ID,
        orderNumber: 'so-custom',
      });

      expect(orderRepository.existsByOrderNumber).toHaveBeenCalledWith('SO-CUSTOM', TENANT);
    });

    it('does not publish the order when a line product is missing', async () => {
      orderRepository.existsByOrderNumber.mockResolvedValueOnce(false);
      await expect(
        service.createOrder(TENANT, USER_ID, {
          warehouseId: WH_ID,
          items: [
            { productId: PRODUCT_ID, requestedQuantity: 1 },
            { productId: 'missing-product', requestedQuantity: 1 },
          ],
        }),
      ).rejects.toThrow(/missing or inactive/);
      expect(eventBus.publish).not.toHaveBeenCalled();
    });
  });

  // ── getOrder ─────────────────────────────────────────────────────────────────

  describe('getOrder', () => {
    it('returns the order when found', async () => {
      orderRepository.findById.mockResolvedValueOnce(makeOrder());
      const result = await service.getOrder(TENANT, ORDER_ID);
      expect(result.id).toBe(ORDER_ID);
    });

    it('returns the line product sku when the relation is loaded', async () => {
      const item = makeItem();
      item.product = {
        id: PRODUCT_ID,
        sku: 'SKU-001',
        name: 'Widget A',
        barcode: 'EAN-1',
      } as OrderItem['product'];
      orderRepository.findById.mockResolvedValueOnce(makeOrder({ items: [item] }));
      const result = await service.getOrder(TENANT, ORDER_ID);
      expect(result.items?.[0].product).toEqual({
        id: PRODUCT_ID,
        sku: 'SKU-001',
        name: 'Widget A',
        barcode: 'EAN-1',
      });
      expect(result.items?.[0].shippedQuantity).toBe(3);
    });

    it('throws 404 when order not found', async () => {
      orderRepository.findById.mockResolvedValueOnce(null);
      await expect(service.getOrder(TENANT, 'ghost')).rejects.toThrow(AppException);
    });
  });

  // ── addItem ───────────────────────────────────────────────────────────────────

  describe('addItem', () => {
    it('adds a line item to a DRAFT order', async () => {
      orderRepository.findById.mockResolvedValueOnce(makeOrder());
      const item = makeItem();
      orderItemRepository.save.mockResolvedValueOnce(item);

      const result = await service.addItem(TENANT, ORDER_ID, {
        productId: PRODUCT_ID,
        requestedQuantity: 5,
      });

      expect(result.productId).toBe(PRODUCT_ID);
      expect(result.status).toBe(OrderItemStatus.PENDING);
    });

    it('throws 422 when order is not in DRAFT status', async () => {
      orderRepository.findById.mockResolvedValueOnce(makeOrder({ status: OrderStatus.CONFIRMED }));
      await expect(
        service.addItem(TENANT, ORDER_ID, { productId: PRODUCT_ID, requestedQuantity: 1 }),
      ).rejects.toThrow(AppException);
    });
  });

  // ── removeItem ────────────────────────────────────────────────────────────────

  describe('removeItem', () => {
    const removed = () => (orderItemRepository as unknown as { delete: jest.Mock }).delete;

    it('removes an item from a DRAFT order', async () => {
      orderRepository.findById.mockResolvedValueOnce(makeOrder());
      orderItemRepository.findById.mockResolvedValueOnce(makeItem());

      await expect(service.removeItem(TENANT, ORDER_ID, ITEM_ID)).resolves.toBeUndefined();
      expect(removed()).toHaveBeenCalledWith({ id: ITEM_ID, tenantId: TENANT });
    });

    it('changes nothing when the order was confirmed after it was read', async () => {
      lockedStatus = OrderStatus.CONFIRMED;
      orderRepository.findById.mockImplementation(async () => makeOrder());
      orderItemRepository.findById.mockResolvedValueOnce(makeItem());

      await expect(service.removeItem(TENANT, ORDER_ID, ITEM_ID)).rejects.toThrow(/DRAFT/);
      await expect(
        service.addItem(TENANT, ORDER_ID, { productId: PRODUCT_ID, requestedQuantity: 1 }),
      ).rejects.toThrow(/DRAFT/);
      await expect(service.updateOrder(TENANT, ORDER_ID, { notes: 'x' })).rejects.toThrow(/DRAFT/);
      expect(removed()).not.toHaveBeenCalled();
      expect(orderItemRepository.save).not.toHaveBeenCalled();
      expect(orderRepository.save).not.toHaveBeenCalled();
    });

    it('throws 404 when item not found', async () => {
      orderRepository.findById.mockResolvedValueOnce(makeOrder());
      orderItemRepository.findById.mockResolvedValueOnce(null);

      await expect(service.removeItem(TENANT, ORDER_ID, 'ghost')).rejects.toThrow(AppException);
    });
  });

  // ── transitionStatus ──────────────────────────────────────────────────────────

  describe('transitionStatus', () => {
    it('does not confirm an empty order', async () => {
      orderRepository.findById.mockResolvedValueOnce(makeOrder());
      await expect(
        service.transitionStatus(TENANT, ORDER_ID, OrderStatus.CONFIRMED, USER_ID),
      ).rejects.toThrow(/Empty order/);
      expect(orderRepository.save).not.toHaveBeenCalled();
      expect(eventBus.publish).not.toHaveBeenCalled();
    });

    it('throws 422 for invalid transition (DRAFT → SHIPPED)', async () => {
      orderRepository.findById.mockResolvedValueOnce(makeOrder());
      await expect(service.transitionStatus(TENANT, ORDER_ID, OrderStatus.SHIPPED)).rejects.toThrow(
        AppException,
      );
    });

    it('throws 422 when order is already in a terminal state', async () => {
      orderRepository.findById.mockResolvedValueOnce(makeOrder({ status: OrderStatus.CANCELLED }));
      await expect(
        service.transitionStatus(TENANT, ORDER_ID, OrderStatus.CONFIRMED),
      ).rejects.toThrow(AppException);
    });

    it('rejects IN_PICKING → PICKED through the generic path (only the pick command sets PICKED)', async () => {
      orderRepository.findById.mockResolvedValueOnce(makeOrder({ status: OrderStatus.IN_PICKING }));

      await expect(
        service.transitionStatus(TENANT, ORDER_ID, OrderStatus.PICKED, USER_ID),
      ).rejects.toThrow(/set by the pick command/);
      expect(orderRepository.save).not.toHaveBeenCalled();
    });

    it('rejects PACKED → SHIPPED without the shipment command (would skip stock reduction)', async () => {
      const order = makeOrder({ status: OrderStatus.PACKED });
      orderRepository.findById.mockResolvedValueOnce(order);

      await expect(
        service.transitionStatus(TENANT, ORDER_ID, OrderStatus.SHIPPED, USER_ID),
      ).rejects.toThrow(AppException);
      expect(orderRepository.save).not.toHaveBeenCalled();
      expect(eventBus.publish).not.toHaveBeenCalled();
    });
  });
});
