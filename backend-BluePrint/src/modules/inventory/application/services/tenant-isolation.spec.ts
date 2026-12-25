import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { EventBusService } from '../../../../infrastructure/event-bus/event-bus.service';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import { Role } from '../../../../shared/types/role.enum';
import { Product, ProductUnit } from '../../domain/entities/product.entity';
import { InventoryItem } from '../../domain/entities/inventory-item.entity';
import { ProductRepository } from '../../infrastructure/repositories/product.repository';
import { InventoryItemRepository } from '../../infrastructure/repositories/inventory-item.repository';
import { InventoryMovementRepository } from '../../infrastructure/repositories/inventory-movement.repository';
import { InventoryService } from './inventory.service';

/**
 * Two synthetic organisations with random ids. Fakes filter by tenant the same way the real
 * repositories and SQL do (WHERE tenant_id = $n), so a foreign id must come back as not found.
 */
describe('inventory tenant isolation', () => {
  const TENANT_A = randomUUID();
  const TENANT_B = randomUUID();
  const WH_A = randomUUID();
  const WH_B = randomUUID();
  const USER_A = randomUUID();
  const CELL_B = randomUUID();
  const PRODUCT_B = randomUUID();
  const ITEM_B = randomUUID();

  const productB = Object.assign(new Product(), {
    id: PRODUCT_B,
    tenantId: TENANT_B,
    sku: 'SHARED-SKU',
    name: 'Tenant B product',
    barcode: '5901234123457',
    unit: ProductUnit.PIECE,
    isActive: true,
  });
  const itemB = Object.assign(new InventoryItem(), {
    id: ITEM_B,
    tenantId: TENANT_B,
    warehouseId: WH_B,
    productId: PRODUCT_B,
    cellId: CELL_B,
    quantity: 50,
    reservedQuantity: 0,
  });

  let sqlLog: string[];
  let products: Product[];
  let items: InventoryItem[];
  let cells: Array<{
    id: string;
    tenantId: string;
    barcode: string;
    warehouseId: string;
    code: string;
  }>;
  let service: InventoryService;
  let productSave: jest.Mock;
  let transaction: jest.Mock;

  beforeEach(() => {
    sqlLog = [];
    products = [productB];
    items = [itemB];
    cells = [
      { id: CELL_B, tenantId: TENANT_B, barcode: 'CELL-B-01', warehouseId: WH_B, code: 'B-01' },
    ];
    productSave = jest.fn(async (p: Product) => p);
    transaction = jest.fn(async (fn: (m: unknown) => unknown) => fn(manager));

    // Emulates the SQL the write paths issue. Returns rows only when the tenant param matches.
    const manager = {
      query: jest.fn(async (sql: string, params: unknown[] = []) => {
        sqlLog.push(sql);
        if (/FROM warehouses WHERE id = \$1/.test(sql)) {
          return params[0] === WH_A
            ? [{ id: WH_A, tenantId: TENANT_A, isActive: true }]
            : params[0] === WH_B
              ? [{ id: WH_B, tenantId: TENANT_B, isActive: true }]
              : [];
        }
        if (/FROM users WHERE id = \$1/.test(sql)) {
          // Actor is a WAREHOUSE_ADMIN of tenant A only, so the permission check passes and tenant checks decide.
          return params[0] === USER_A && params[1] === TENANT_A
            ? [{ role: Role.WAREHOUSE_ADMIN }]
            : [];
        }
        if (/FROM inventory_items WHERE id = \$1 AND tenant_id = \$2/.test(sql)) {
          return items
            .filter((i) => i.id === params[0] && i.tenantId === params[1])
            .map((i) => ({
              id: i.id,
              tenant_id: i.tenantId,
              warehouse_id: i.warehouseId,
              product_id: i.productId,
              cell_id: i.cellId,
              quantity: i.quantity,
              reserved_quantity: i.reservedQuantity,
              lot_number: null,
              serial_number: null,
              expiry_date: null,
              cost_price: null,
            }));
        }
        return [];
      }),
    };

    const dataSource = {
      transaction,
      query: manager.query,
      getRepository: () => ({
        find: jest.fn().mockResolvedValue([]),
        findOne: jest.fn(
          async (opts: { where: { barcode: string; warehouseId: string; tenantId: string } }) =>
            cells.find(
              (c) =>
                c.barcode === opts.where.barcode &&
                c.warehouseId === opts.where.warehouseId &&
                c.tenantId === opts.where.tenantId,
            ) ?? null,
        ),
      }),
    };

    const productRepo = {
      findActivePage: jest.fn(async (tenantId: string) =>
        products.filter((p) => p.tenantId === tenantId),
      ),
      findById: jest.fn(
        async (id: string, tenantId: string) =>
          products.find((p) => p.id === id && p.tenantId === tenantId) ?? null,
      ),
      findBySku: jest.fn(
        async (sku: string, tenantId: string) =>
          products.find((p) => p.sku === sku.toUpperCase() && p.tenantId === tenantId) ?? null,
      ),
      findByBarcode: jest.fn(
        async (barcode: string, tenantId: string) =>
          products.find((p) => p.barcode === barcode && p.tenantId === tenantId) ?? null,
      ),
      existsBySku: jest.fn(async (sku: string, tenantId: string) =>
        products.some((p) => p.sku === sku && p.tenantId === tenantId),
      ),
      save: productSave,
    };
    const itemRepo = {
      findPage: jest.fn(async (warehouseId: string, tenantId: string) =>
        items.filter((i) => i.warehouseId === warehouseId && i.tenantId === tenantId),
      ),
      findByProductAndWarehouse: jest.fn(
        async (productId: string, warehouseId: string, tenantId: string) =>
          items.filter(
            (i) =>
              i.productId === productId && i.warehouseId === warehouseId && i.tenantId === tenantId,
          ),
      ),
      findByCell: jest.fn(async (cellId: string, tenantId: string) =>
        items.filter((i) => i.cellId === cellId && i.tenantId === tenantId),
      ),
    };
    const movementRepo = {
      findPage: jest.fn(async () => []),
    };

    service = new InventoryService(
      productRepo as unknown as ProductRepository,
      itemRepo as unknown as InventoryItemRepository,
      movementRepo as unknown as InventoryMovementRepository,
      dataSource as unknown as DataSource,
      { publish: jest.fn() } as unknown as EventBusService,
      new CommandScopeService(dataSource as unknown as DataSource),
    );
  });

  const writes = () => sqlLog.filter((s) => /^\s*(UPDATE|INSERT|DELETE)/i.test(s));

  it('does not return tenant B products to tenant A', async () => {
    const page = await service.listProducts(TENANT_A);
    expect(page.items).toEqual([]);
    await expect(service.getProduct(TENANT_A, PRODUCT_B)).rejects.toMatchObject({ status: 404 });
  });

  it('does not update tenant B products from tenant A', async () => {
    await expect(
      service.updateProduct(TENANT_A, PRODUCT_B, { name: 'pwned' }),
    ).rejects.toMatchObject({
      status: 404,
    });
    expect(productSave).not.toHaveBeenCalled();
  });

  it('does not treat tenant B SKU as a conflict, and keeps the new product in tenant A', async () => {
    const created = await service.createProduct(TENANT_A, { name: 'A product', sku: 'shared-sku' });
    expect(created.tenantId).toBe(TENANT_A);
    expect(productSave).toHaveBeenCalledWith(expect.objectContaining({ tenantId: TENANT_A }));
  });

  it('does not list tenant B inventory for a warehouse id from tenant B', async () => {
    await expect(service.listInventory(TENANT_A, WH_B)).resolves.toMatchObject({ items: [] });
  });

  it('does not scan tenant B product or cell barcodes', async () => {
    await expect(service.scan(TENANT_A, '5901234123457', WH_B)).rejects.toMatchObject({
      status: 404,
    });
    await expect(service.scan(TENANT_A, 'CELL-B-01', WH_B)).rejects.toMatchObject({ status: 404 });
  });

  it('rejects a move that names tenant B warehouse, with no stock write', async () => {
    await expect(
      service.move(TENANT_A, USER_A, {
        inventoryItemId: ITEM_B,
        warehouseId: WH_B,
        fromCellId: CELL_B,
        type: 'TRANSFER' as never,
        quantity: 1,
        toCellId: randomUUID(),
      } as never),
    ).rejects.toMatchObject({ status: 422 });
    expect(transaction).not.toHaveBeenCalled();
  });

  it('does not move tenant B stock even with tenant A warehouse id', async () => {
    await expect(
      service.move(TENANT_A, USER_A, {
        inventoryItemId: ITEM_B,
        warehouseId: WH_A,
        fromCellId: CELL_B,
        type: 'OUTBOUND' as never,
        quantity: 1,
      } as never),
    ).rejects.toMatchObject({ status: 404 });
    expect(writes()).toEqual([]);
  });

  it('does not adjust tenant B stock from tenant A and writes nothing', async () => {
    await expect(
      service.adjust(TENANT_A, USER_A, {
        inventoryItemId: ITEM_B,
        warehouseId: WH_B,
        expectedQuantity: 50,
        actualQuantity: 0,
        reason: 'cross-tenant probe',
      }),
    ).rejects.toMatchObject({ status: 404 });
    expect(writes()).toEqual([]);
  });

  it('does not list tenant B movements', async () => {
    const page = await service.listMovements(TENANT_A, { warehouseId: WH_B });
    expect(page.items).toEqual([]);
  });
});
