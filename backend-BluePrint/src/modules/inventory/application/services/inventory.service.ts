import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { EventBusService } from '../../../../infrastructure/event-bus/event-bus.service';
import { AppException } from '../../../../shared/exceptions/app.exception';
import {
  assertStockPermission,
  stockPermissionForMovement,
} from '../../../../shared/authz/stock-permissions';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import { Cell } from '../../../warehouse/domain/entities/cell.entity';
import { InventoryItem } from '../../domain/entities/inventory-item.entity';
import { MovementStatus, MovementType } from '../../domain/entities/inventory-movement.entity';
import { applyStockMove, SavedMovement } from './stock-move';
import { localDateStartToUtcIso } from '../../../orders/infrastructure/repositories/order.repository';
import { applyStockAdjustment } from './stock-adjust';
import { lockItemTasks, syncItemTasks } from '../../../tasks/application/services/order-tasks';
import { rowsOf } from '../../../../shared/database/rows-of';
import {
  decodeMovementCursor,
  includesTerm,
  ListQuery,
  pageMovements,
  sliceList,
} from './movement-page';
import { lockUnitChange } from './product-unit';
import { Product } from '../../domain/entities/product.entity';
import { InventoryItemRepository } from '../../infrastructure/repositories/inventory-item.repository';
import { InventoryMovementRepository } from '../../infrastructure/repositories/inventory-movement.repository';
import { ProductRepository } from '../../infrastructure/repositories/product.repository';
import { CreateProductDto } from '../dto/create-product.dto';
import { MoveInventoryDto } from '../dto/move-inventory.dto';
import { UpdateProductDto } from '../dto/update-product.dto';
import {
  InventoryItemResponseDto,
  MovementPageDto,
  MovementResponseDto,
  ProductResponseDto,
  ScanResultDto,
} from '../dto/inventory-response.dto';

@Injectable()
export class InventoryService {
  private readonly logger = new Logger(InventoryService.name);

  constructor(
    private readonly productRepository: ProductRepository,
    private readonly inventoryItemRepository: InventoryItemRepository,
    private readonly movementRepository: InventoryMovementRepository,
    private readonly dataSource: DataSource,
    private readonly eventBus: EventBusService,
    private readonly scope: CommandScopeService,
  ) {}

  // ── Products ────────────────────────────────────────────────────────────────

  async listProducts(
    tenantId: string,
    query: ListQuery = {},
  ): Promise<{ items: ProductResponseDto[]; nextCursor: string | null }> {
    const products = await this.productRepository.findActivePage(tenantId, query);
    const mapped = products.map((product) => this.toProductResponse(product));
    let page: { items: ProductResponseDto[]; nextCursor: string | null };
    try {
      page = sliceList(mapped, query, (product) =>
        includesTerm(query.search, [product.sku, product.name, product.barcode]),
      );
    } catch {
      throw AppException.unprocessable('Invalid list cursor');
    }
    const code = query.search?.trim();
    const exact = code ? await this.productRepository.findExact(code, tenantId) : null;
    if (!exact) return page;
    // «SKU-1» must not hide behind a thousand newer «SKU-1…»: it opens the first page and is not repeated later.
    const others = page.items.filter((product) => product.id !== exact.id);
    return {
      items: query.cursor ? others : [this.toProductResponse(exact), ...others],
      nextCursor: page.nextCursor,
    };
  }

  async createProduct(tenantId: string, dto: CreateProductDto): Promise<ProductResponseDto> {
    const sku = dto.sku.toUpperCase();
    const exists = await this.productRepository.existsBySku(sku, tenantId);
    if (exists) throw AppException.alreadyExists(`Product with SKU "${sku}" already exists`);

    const product = Object.assign(new Product(), {
      tenantId,
      sku,
      name: dto.name,
      description: dto.description ?? null,
      barcode: dto.barcode ?? null,
      unit: dto.unit ?? 'PIECE',
      weight: dto.weight ?? null,
      volume: dto.volume ?? null,
      minStockLevel: dto.minStockLevel ?? 0,
      maxStockLevel: dto.maxStockLevel ?? null,
      reorderPoint: dto.reorderPoint ?? 0,
      attributes: dto.attributes ?? {},
      isActive: true,
    });

    const saved = await this.saveProduct(product);
    this.logger.log(`Product "${saved.sku}" created for tenant ${tenantId}`);
    return this.toProductResponse(saved);
  }

  async getProduct(tenantId: string, productId: string): Promise<ProductResponseDto> {
    const product = await this.productRepository.findById(productId, tenantId);
    if (!product) throw AppException.notFound('Product', productId);
    return this.toProductResponse(product);
  }

  async updateProduct(
    tenantId: string,
    productId: string,
    dto: UpdateProductDto,
  ): Promise<ProductResponseDto> {
    const product = await this.productRepository.findById(productId, tenantId);
    if (!product) throw AppException.notFound('Product', productId);
    const { sku: savedSku } = product;

    if (dto.sku) {
      const sku = dto.sku.toUpperCase();
      const conflict = await this.productRepository.existsBySku(sku, tenantId, productId);
      if (conflict) throw AppException.conflict(`SKU "${sku}" is already taken`);
      product.sku = sku;
    }

    if (dto.name !== undefined) product.name = dto.name;
    if (dto.description !== undefined) product.description = dto.description ?? null;
    if (dto.barcode !== undefined) product.barcode = dto.barcode ?? null;
    if (dto.unit !== undefined) product.unit = dto.unit;
    if (dto.weight !== undefined) product.weight = dto.weight ?? null;
    if (dto.volume !== undefined) product.volume = dto.volume ?? null;
    if (dto.minStockLevel !== undefined) product.minStockLevel = dto.minStockLevel;
    if (dto.maxStockLevel !== undefined) product.maxStockLevel = dto.maxStockLevel ?? null;
    if (dto.reorderPoint !== undefined) product.reorderPoint = dto.reorderPoint;
    if (dto.attributes !== undefined) product.attributes = dto.attributes;
    if (dto.isActive !== undefined) product.isActive = dto.isActive;

    const { unit } = dto;
    if (unit === undefined) return this.toProductResponse(await this.saveProduct(product));
    return this.toProductResponse(
      await this.dataSource.transaction(async (m) => {
        await lockUnitChange(m, tenantId, [{ sku: savedSku, unit }]);
        return this.saveProduct(product, m.getRepository(Product));
      }),
    );
  }

  /** The indexes are the check: a look-up first would still let two requests through. */
  private async saveProduct(
    product: Product,
    products: { save(product: Product): Promise<Product> } = this.productRepository,
  ): Promise<Product> {
    try {
      return await products.save(product);
    } catch (error) {
      const { constraint } = error as { constraint?: string };
      if (constraint === 'uq_products_barcode_per_tenant')
        throw AppException.conflict('A barcode already belongs to another product');
      if (constraint === 'uq_products_sku_per_tenant')
        throw AppException.alreadyExists(`Product with SKU "${product.sku}" already exists`);
      throw error;
    }
  }

  // ── Inventory items ─────────────────────────────────────────────────────────

  async listInventory(
    tenantId: string,
    warehouseId: string,
    query: ListQuery = {},
  ): Promise<{ items: InventoryItemResponseDto[]; nextCursor: string | null }> {
    const items = await this.inventoryItemRepository.findPage(warehouseId, tenantId, query);
    const mapped = items.map((item) => this.toItemResponse(item));
    try {
      return sliceList(mapped, query, (item) =>
        includesTerm(query.search, [
          item.product?.sku,
          item.product?.name,
          item.lotNumber,
          item.serialNumber,
          item.cell?.code,
        ]),
      );
    } catch {
      throw AppException.unprocessable('Invalid list cursor');
    }
  }

  async listMovements(
    tenantId: string,
    query: {
      warehouseId: string;
      inventoryItemId?: string;
      type?: string;
      productId?: string;
      performedBy?: string;
      zoneId?: string;
      /** Local calendar days, YYYY-MM-DD, in `timezone`; the end day is not included. */
      start?: string;
      endExclusive?: string;
      timezone?: string;
      cursor?: string;
      limit?: number;
    },
  ): Promise<MovementPageDto> {
    const limit = Math.min(
      100,
      Math.max(1, query.limit && Number.isInteger(query.limit) ? query.limit : 50),
    );
    let cursor: { createdAt: string; id: string } | undefined;
    if (query.cursor) {
      try {
        cursor = decodeMovementCursor(query.cursor);
      } catch {
        throw AppException.unprocessable('Invalid movement cursor');
      }
    }
    const type =
      query.type && Object.values(MovementType).includes(query.type as MovementType)
        ? (query.type as MovementType)
        : undefined;
    if (query.type && !type) throw AppException.unprocessable('Unknown movement type');
    const rows = await this.movementRepository.findPage({
      tenantId,
      warehouseId: query.warehouseId,
      inventoryItemId: query.inventoryItemId,
      type,
      productId: query.productId,
      performedBy: query.performedBy,
      zoneId: query.zoneId,
      startUtc: dayStart(query.start, query.timezone),
      endUtc: dayStart(query.endExclusive, query.timezone),
      cursor,
      limit: limit + 1,
    });
    const visible = rows.filter(
      (row) => row.tenantId === tenantId && row.status === MovementStatus.COMPLETED,
    );
    return pageMovements(
      visible.map((row) => ({
        ...this.toMovementResponse(row),
        performerName: row.performerName ?? null,
        sku: row.product?.sku ?? null,
        productName: row.product?.name ?? null,
        fromCellCode: row.fromCell?.code ?? null,
        toCellCode: row.toCell?.code ?? null,
        // Shipments and adjustments do not copy the lot into the movement; the stock row has it.
        lotNumber: row.lotNumber ?? row.inventoryItem?.lotNumber ?? null,
        serialNumber: row.serialNumber ?? row.inventoryItem?.serialNumber ?? null,
        expiryDate: row.expiryDate ?? row.inventoryItem?.expiryDate ?? null,
      })),
      limit,
    );
  }

  // ── Scan ─────────────────────────────────────────────────────────────────────

  /**
   * Resolve a scanned barcode to either:
   *   - A product (by product barcode) — shows stock across all cells
   *   - A cell (by cell barcode)       — shows all items in that cell
   */
  async scan(tenantId: string, barcode: string, warehouseId: string): Promise<ScanResultDto> {
    // 1. Try product barcode
    const byBarcode = await this.productRepository.findByBarcode(barcode, tenantId);
    const bySku = byBarcode ? null : await this.productRepository.findBySku(barcode, tenantId);
    const product = byBarcode ?? (bySku?.isActive ? bySku : null);
    if (product) {
      const items = await this.inventoryItemRepository.findByProductAndWarehouse(
        product.id,
        warehouseId,
        tenantId,
      );
      return {
        matchType: 'PRODUCT',
        product: this.toProductResponse(product),
        inventoryItems: items.map(this.toItemResponse),
      };
    }

    // 2. Try cell barcode (cross-module query via DataSource)
    const cells = this.dataSource.getRepository(Cell);
    let cell = await cells.findOne({
      where: { barcode, warehouseId, tenantId },
      relations: ['zone'],
    });
    if (!cell) {
      // A label without a barcode carries the cell code. Codes repeat between zones: two matches are no match.
      const byCode = await cells.find({
        where: { code: barcode, warehouseId, tenantId },
        relations: ['zone'],
        take: 2,
      });
      if (byCode.length === 1) cell = byCode[0];
    }

    if (cell) {
      const items = await this.inventoryItemRepository.findByCell(cell.id, tenantId);
      return {
        matchType: 'CELL',
        cellId: cell.id,
        cellCode: cell.code,
        zoneCode: cell.zone?.code,
        inventoryItems: items.map(this.toItemResponse),
      };
    }

    throw AppException.notFound('Barcode', barcode);
  }

  // ── Move ──────────────────────────────────────────────────────────────────────

  /**
   * Transactional inventory move:
   *  1. Lock + validate source item (sufficient available qty)
   *  2. Deduct from source, clear cell occupancy if drained
   *  3. Find or create destination inventory item
   *  4. Increment destination, mark cell as occupied
   *  5. Record InventoryMovement (status = COMPLETED)
   *  6. Emit domain event: inventory.moved
   */
  async move(
    tenantId: string,
    performedBy: string,
    dto: MoveInventoryDto,
    manager?: { query: (text: string, params?: unknown[]) => Promise<unknown> },
  ): Promise<MovementResponseDto> {
    // Checked here, not only on the route: sync INVENTORY_MOVE reaches this method too.
    await assertStockPermission(
      manager ?? this.dataSource,
      tenantId,
      performedBy,
      stockPermissionForMovement(dto.type),
    );
    await this.scope.assertCommand(
      {
        tenantId,
        warehouseId: dto.warehouseId,
        cellIds: [dto.fromCellId, dto.toCellId],
        destinationCellId: dto.toCellId,
        inventoryItemId: dto.inventoryItemId,
        movementType: dto.type,
      },
      manager,
    );
    const run = async (tx: { query: (text: string, params?: unknown[]) => Promise<unknown> }) => {
      const sql = {
        query: async (text: string, params?: unknown[]) => rowsOf(await tx.query(text, params)),
      };
      await lockItemTasks(sql, tenantId, dto.inventoryItemId);
      const moved = await applyStockMove(sql, {
        tenantId,
        warehouseId: dto.warehouseId,
        inventoryItemId: dto.inventoryItemId,
        type: dto.type,
        quantity: dto.quantity,
        fromCellId: dto.fromCellId,
        toCellId: dto.toCellId,
        performedBy,
        reference: dto.reference,
        notes: dto.notes,
        commandId: dto.commandId,
      });
      await syncItemTasks(sql, { tenantId, inventoryItemId: dto.inventoryItemId, performedBy });
      return moved;
    };
    const movement = manager ? await run(manager) : await this.dataSource.transaction(run);

    this.logger.log(
      `Inventory moved: item=${dto.inventoryItemId} qty=${dto.quantity} ` +
        `from=${dto.fromCellId ?? 'none'} to=${dto.toCellId ?? 'none'} by=${performedBy}`,
    );

    // The caller's transaction is not committed yet, so a move event would describe a rollback.
    if (!manager)
      void this.eventBus.publish({
        eventName: 'inventory.moved',
        occurredAt: new Date(),
        aggregateId: movement.id,
        tenantId,
        payload: {
          movementId: movement.id,
          inventoryItemId: dto.inventoryItemId,
          productId: movement.productId,
          warehouseId: dto.warehouseId,
          fromCellId: movement.fromCellId,
          toCellId: movement.toCellId,
          quantity: dto.quantity,
          type: dto.type,
          performedBy,
        },
      });

    return this.toMovementResponse(movement);
  }

  async adjust(
    tenantId: string,
    performedBy: string,
    dto: {
      inventoryItemId: string;
      warehouseId: string;
      expectedQuantity: number;
      actualQuantity?: number;
      delta?: number;
      reason: string;
    },
  ): Promise<{ before: number; after: number }> {
    await assertStockPermission(this.dataSource, tenantId, performedBy, 'stock.adjust');
    return this.dataSource.transaction((manager) =>
      applyStockAdjustment(
        { query: (text, params) => manager.query(text, params) },
        { ...dto, tenantId, performedBy },
      ),
    );
  }

  // ── Mappers ──────────────────────────────────────────────────────────────────

  private toProductResponse(p: Product): ProductResponseDto {
    return {
      id: p.id,
      tenantId: p.tenantId,
      sku: p.sku,
      name: p.name,
      description: p.description,
      barcode: p.barcode,
      unit: p.unit,
      weight: p.weight,
      volume: p.volume,
      minStockLevel: p.minStockLevel,
      maxStockLevel: p.maxStockLevel,
      reorderPoint: p.reorderPoint,
      attributes: p.attributes,
      isActive: p.isActive,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    };
  }

  private toItemResponse(item: InventoryItem): InventoryItemResponseDto {
    return {
      id: item.id,
      tenantId: item.tenantId,
      warehouseId: item.warehouseId,
      productId: item.productId,
      cellId: item.cellId,
      quantity: item.quantity,
      reservedQuantity: item.reservedQuantity,
      availableQuantity: item.availableQuantity,
      lotNumber: item.lotNumber,
      serialNumber: item.serialNumber,
      expiryDate: item.expiryDate,
      costPrice: item.costPrice,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      product: item.product
        ? {
            id: item.product.id,
            sku: item.product.sku,
            name: item.product.name,
            barcode: item.product.barcode,
          }
        : undefined,
      cell: item.cell ? { id: item.cell.id, code: item.cell.code } : undefined,
    };
  }

  private toMovementResponse(
    m:
      | SavedMovement
      | {
          id: string;
          tenantId: string;
          warehouseId: string;
          productId: string;
          inventoryItemId: string;
          fromCellId: string | null;
          toCellId: string | null;
          type: string;
          status: string;
          quantity: number;
          reference: string | null;
          notes: string | null;
          performedBy: string | null;
          completedAt: Date | null;
          createdAt: Date;
          updatedAt: Date;
        },
  ): MovementResponseDto {
    return {
      id: m.id,
      tenantId: m.tenantId,
      warehouseId: m.warehouseId,
      productId: m.productId,
      inventoryItemId: m.inventoryItemId,
      fromCellId: m.fromCellId,
      toCellId: m.toCellId,
      type: m.type as MovementType,
      status: m.status as MovementStatus,
      quantity: m.quantity,
      reference: m.reference,
      notes: m.notes,
      performedBy: m.performedBy,
      completedAt: m.completedAt,
      createdAt: m.createdAt,
      updatedAt: m.updatedAt,
    };
  }
}

function dayStart(day?: string, timezone = 'UTC'): string | undefined {
  if (!day) return undefined;
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(Date.parse(day)))
      throw new RangeError(day);
    return localDateStartToUtcIso(day, timezone);
  } catch {
    throw AppException.unprocessable(
      'Дата должна быть в виде ГГГГ-ММ-ДД, часовой пояс из списка IANA',
    );
  }
}
