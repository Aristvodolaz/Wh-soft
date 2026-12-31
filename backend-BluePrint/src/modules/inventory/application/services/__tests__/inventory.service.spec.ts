import { Test, TestingModule } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import { CommandScopeService } from '../../../../../shared/tenant/command-scope.service';
import { EventBusService } from '../../../../../infrastructure/event-bus/event-bus.service';
import { AppException } from '../../../../../shared/exceptions/app.exception';
import { InventoryItem } from '../../../domain/entities/inventory-item.entity';
import { MovementStatus, MovementType } from '../../../domain/entities/inventory-movement.entity';
import { Product, ProductUnit } from '../../../domain/entities/product.entity';
import { InventoryItemRepository } from '../../../infrastructure/repositories/inventory-item.repository';
import { InventoryMovementRepository } from '../../../infrastructure/repositories/inventory-movement.repository';
import { ProductRepository } from '../../../infrastructure/repositories/product.repository';
import { CreateProductDto } from '../../dto/create-product.dto';
import { InventoryService } from '../inventory.service';

// ── helpers ───────────────────────────────────────────────────────────────────

const TENANT = 'tenant-uuid';
const WH_ID = 'wh-uuid';
const PRODUCT_ID = 'product-uuid';
const ITEM_ID = 'item-uuid';
const CELL_A = 'cell-a-uuid';

const makeProduct = (overrides: Partial<Product> = {}): Product =>
  Object.assign(new Product(), {
    id: PRODUCT_ID,
    tenantId: TENANT,
    sku: 'SKU-001',
    name: 'Widget A',
    description: null,
    barcode: null,
    unit: ProductUnit.PIECE,
    weight: null,
    volume: null,
    minStockLevel: 0,
    maxStockLevel: null,
    reorderPoint: 0,
    attributes: {},
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });

const makeItem = (overrides: Partial<InventoryItem> = {}): InventoryItem => {
  const item = Object.assign(new InventoryItem(), {
    id: ITEM_ID,
    tenantId: TENANT,
    warehouseId: WH_ID,
    productId: PRODUCT_ID,
    cellId: CELL_A,
    quantity: 100,
    reservedQuantity: 10,
    lotNumber: null,
    serialNumber: null,
    expiryDate: null,
    costPrice: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  });
  return item;
};

function movement(id: string, tenantId: string, status: MovementStatus, createdAt: Date) {
  return {
    id,
    tenantId,
    warehouseId: WH_ID,
    productId: PRODUCT_ID,
    inventoryItemId: ITEM_ID,
    fromCellId: null,
    toCellId: null,
    type: MovementType.TRANSFER,
    status,
    quantity: 1,
    reference: null,
    notes: null,
    performedBy: null,
    completedAt: createdAt,
    createdAt,
    updatedAt: createdAt,
  };
}

// ── suite ─────────────────────────────────────────────────────────────────────

describe('InventoryService', () => {
  let service: InventoryService;
  let productRepository: jest.Mocked<ProductRepository>;
  let inventoryItemRepository: jest.Mocked<InventoryItemRepository>;
  let movementRepository: jest.Mocked<InventoryMovementRepository>;
  let dataSource: jest.Mocked<DataSource>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        InventoryService,
        {
          provide: ProductRepository,
          useValue: {
            findActivePage: jest.fn(),
            findById: jest.fn(),
            findByBarcode: jest.fn(),
            findBySku: jest.fn(),
            existsBySku: jest.fn(),
            save: jest.fn(),
          },
        },
        {
          provide: InventoryItemRepository,
          useValue: {
            findPage: jest.fn(),
            findByProductAndWarehouse: jest.fn(),
            findByCell: jest.fn(),
          },
        },
        {
          provide: InventoryMovementRepository,
          useValue: { save: jest.fn(), findPage: jest.fn() },
        },
        {
          provide: DataSource,
          useValue: {
            transaction: jest.fn(),
            getRepository: jest.fn(),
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
      ],
    }).compile();

    service = module.get<InventoryService>(InventoryService);
    productRepository = module.get(ProductRepository);
    inventoryItemRepository = module.get(InventoryItemRepository);
    movementRepository = module.get(InventoryMovementRepository);
    dataSource = module.get(DataSource);
  });

  // ── createProduct ──────────────────────────────────────────────────────────

  describe('createProduct', () => {
    const dto: CreateProductDto = { name: 'New Widget', sku: 'sku-new' };

    it('creates and returns the product', async () => {
      productRepository.existsBySku.mockResolvedValueOnce(false);
      productRepository.save.mockResolvedValueOnce(makeProduct({ sku: 'SKU-NEW' }));

      const result = await service.createProduct(TENANT, dto);

      expect(productRepository.existsBySku).toHaveBeenCalledWith('SKU-NEW', TENANT);
      expect(result.sku).toBe('SKU-NEW');
    });

    it('throws 409 when SKU is already taken', async () => {
      productRepository.existsBySku.mockResolvedValueOnce(true);
      await expect(service.createProduct(TENANT, dto)).rejects.toThrow(AppException);
    });

    it('tells a taken barcode apart from a server failure', async () => {
      const taken = { code: '23505', constraint: 'uq_products_barcode_per_tenant' };
      productRepository.existsBySku.mockResolvedValue(false);
      productRepository.findById.mockResolvedValue(makeProduct());
      productRepository.save.mockRejectedValue(taken);
      const message = 'A barcode already belongs to another product';
      await expect(service.createProduct(TENANT, dto)).rejects.toThrow(message);
      await expect(service.updateProduct(TENANT, PRODUCT_ID, { barcode: '1' })).rejects.toThrow(
        message,
      );
    });

    it('uppercases the SKU', async () => {
      productRepository.existsBySku.mockResolvedValueOnce(false);
      productRepository.save.mockResolvedValueOnce(makeProduct({ sku: 'SKU-ABC' }));
      await service.createProduct(TENANT, { name: 'X', sku: 'sku-abc' });
      expect(productRepository.existsBySku).toHaveBeenCalledWith('SKU-ABC', TENANT);
    });
  });

  // ── getProduct ─────────────────────────────────────────────────────────────

  describe('getProduct', () => {
    it('returns the product when found', async () => {
      productRepository.findById.mockResolvedValueOnce(makeProduct());
      const result = await service.getProduct(TENANT, PRODUCT_ID);
      expect(result.id).toBe(PRODUCT_ID);
    });

    it('throws 404 when product not found', async () => {
      productRepository.findById.mockResolvedValueOnce(null);
      await expect(service.getProduct(TENANT, 'ghost')).rejects.toThrow(AppException);
    });
  });

  // ── listInventory ──────────────────────────────────────────────────────────

  describe('listInventory', () => {
    it('returns mapped inventory items', async () => {
      inventoryItemRepository.findPage.mockResolvedValueOnce([makeItem()]);
      const result = await service.listInventory(TENANT, WH_ID);
      expect(result.items).toHaveLength(1);
      expect(result.items[0].availableQuantity).toBe(90); // 100 - 10
    });

    it('includes the product sku and cell code when those relations are loaded', async () => {
      const item = makeItem();
      item.product = makeProduct();
      item.cell = { id: CELL_A, code: 'A-01' } as InventoryItem['cell'];
      inventoryItemRepository.findPage.mockResolvedValueOnce([item]);
      const result = await service.listInventory(TENANT, WH_ID);
      expect(result.items[0].product).toEqual({
        id: PRODUCT_ID,
        sku: 'SKU-001',
        name: 'Widget A',
        barcode: null,
      });
      expect(result.items[0].cell).toEqual({ id: CELL_A, code: 'A-01' });
    });
  });

  describe('listMovements', () => {
    it('returns only completed rows of this tenant and asks the repository with that tenant', async () => {
      const createdAt = new Date('2026-06-01T12:00:00.000Z');
      movementRepository.findPage.mockResolvedValueOnce([
        movement('foreign', 'other-tenant', MovementStatus.COMPLETED, createdAt),
        movement('pending', TENANT, MovementStatus.PENDING, createdAt),
        movement('posted', TENANT, MovementStatus.COMPLETED, createdAt),
      ] as never);

      const page = await service.listMovements(TENANT, { warehouseId: WH_ID, limit: 20 });

      expect(movementRepository.findPage).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: TENANT, warehouseId: WH_ID, limit: 21 }),
      );
      expect(page.items.map((row) => row.id)).toEqual(['posted']);
      expect(page.nextCursor).toBeNull();
    });
  });

  // ── scan ───────────────────────────────────────────────────────────────────

  describe('scan', () => {
    it('returns PRODUCT match when barcode matches a product', async () => {
      productRepository.findByBarcode.mockResolvedValueOnce(makeProduct({ barcode: 'EAN-123' }));
      inventoryItemRepository.findByProductAndWarehouse.mockResolvedValueOnce([makeItem()]);

      const result = await service.scan(TENANT, 'EAN-123', WH_ID);

      expect(result.matchType).toBe('PRODUCT');
      expect(result.product?.sku).toBe('SKU-001');
      expect(result.inventoryItems).toHaveLength(1);
    });

    it('matches an active product by SKU when the barcode misses', async () => {
      productRepository.findByBarcode.mockResolvedValueOnce(null);
      productRepository.findBySku.mockResolvedValueOnce(makeProduct({ sku: 'SKU-001' }));
      inventoryItemRepository.findByProductAndWarehouse.mockResolvedValueOnce([makeItem()]);

      const result = await service.scan(TENANT, 'sku-001', WH_ID);

      expect(productRepository.findBySku).toHaveBeenCalledWith('sku-001', TENANT);
      expect(result.matchType).toBe('PRODUCT');
      expect(result.product?.sku).toBe('SKU-001');
    });

    it('throws 404 when no product or cell matches', async () => {
      productRepository.findByBarcode.mockResolvedValueOnce(null);
      (dataSource.getRepository as jest.Mock).mockReturnValue({
        find: jest.fn().mockResolvedValue([]),
        findOne: jest.fn().mockResolvedValueOnce(null),
      });
      await expect(service.scan(TENANT, 'UNKNOWN', WH_ID)).rejects.toThrow(AppException);
    });
  });
});
