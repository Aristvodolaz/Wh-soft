import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MovementStatus, MovementType } from '../../domain/entities/inventory-movement.entity';
import { ProductUnit } from '../../domain/entities/product.entity';

// ── Product ───────────────────────────────────────────────────────────────────

export class ProductResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() tenantId: string;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiPropertyOptional() description: string | null;
  @ApiPropertyOptional() barcode: string | null;
  @ApiProperty({ enum: ProductUnit }) unit: ProductUnit;
  @ApiPropertyOptional() weight: number | null;
  @ApiPropertyOptional() volume: number | null;
  @ApiProperty() minStockLevel: number;
  @ApiPropertyOptional() maxStockLevel: number | null;
  @ApiProperty() reorderPoint: number;
  @ApiProperty({ type: Object }) attributes: Record<string, unknown>;
  @ApiProperty() isActive: boolean;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

// ── Inventory Item ────────────────────────────────────────────────────────────

export class StockProductDto {
  @ApiProperty() id: string;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiPropertyOptional() barcode: string | null;
}

export class StockCellDto {
  @ApiProperty() id: string;
  @ApiProperty() code: string;
}

export class InventoryItemResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() tenantId: string;
  @ApiProperty() warehouseId: string;
  @ApiProperty() productId: string;
  @ApiPropertyOptional({ type: StockProductDto }) product?: StockProductDto;
  @ApiPropertyOptional() cellId: string | null;
  @ApiPropertyOptional({ type: StockCellDto }) cell?: StockCellDto;
  @ApiProperty() quantity: number;
  @ApiProperty() reservedQuantity: number;
  @ApiProperty({ description: 'quantity - reservedQuantity' }) availableQuantity: number;
  @ApiPropertyOptional() lotNumber: string | null;
  @ApiPropertyOptional() serialNumber: string | null;
  @ApiPropertyOptional() expiryDate: Date | null;
  @ApiPropertyOptional() costPrice: number | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

// ── Scan result ───────────────────────────────────────────────────────────────

export class ScanResultDto {
  @ApiProperty({
    enum: ['PRODUCT', 'CELL'],
    description: 'What the barcode matched against.',
  })
  matchType: 'PRODUCT' | 'CELL';

  @ApiPropertyOptional({ type: ProductResponseDto })
  product?: ProductResponseDto;

  @ApiPropertyOptional({ type: [InventoryItemResponseDto] })
  inventoryItems?: InventoryItemResponseDto[];

  @ApiPropertyOptional({
    description: 'Cell id when matchType is CELL (needed to complete receive/put-away tasks).',
  })
  cellId?: string;

  @ApiPropertyOptional({ description: 'Cell code when matchType is CELL.' })
  cellCode?: string;

  @ApiPropertyOptional({ description: 'Zone code of the matched cell.' })
  zoneCode?: string;
}

// ── Movement ──────────────────────────────────────────────────────────────────

export class MovementResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() tenantId: string;
  @ApiProperty() warehouseId: string;
  @ApiProperty() productId: string;
  @ApiProperty() inventoryItemId: string;
  @ApiPropertyOptional() fromCellId: string | null;
  @ApiPropertyOptional() toCellId: string | null;
  @ApiProperty({ enum: MovementType }) type: MovementType;
  @ApiProperty({ enum: MovementStatus }) status: MovementStatus;
  @ApiProperty() quantity: number;
  @ApiPropertyOptional() reference: string | null;
  @ApiPropertyOptional() notes: string | null;
  @ApiPropertyOptional() performedBy: string | null;
  @ApiPropertyOptional({ description: 'Employee name. Only in the movement list.' })
  performerName?: string | null;
  @ApiPropertyOptional() sku?: string | null;
  @ApiPropertyOptional() productName?: string | null;
  @ApiPropertyOptional() fromCellCode?: string | null;
  @ApiPropertyOptional() toCellCode?: string | null;
  @ApiPropertyOptional() lotNumber?: string | null;
  @ApiPropertyOptional() serialNumber?: string | null;
  @ApiPropertyOptional() expiryDate?: Date | string | null;
  @ApiPropertyOptional() completedAt: Date | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

export class MovementPageDto {
  @ApiProperty({ type: [MovementResponseDto] }) items: MovementResponseDto[];
  @ApiProperty({ nullable: true }) nextCursor: string | null;
}
