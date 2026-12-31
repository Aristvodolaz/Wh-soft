import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { OrderItemStatus } from '../../domain/entities/order-item.entity';
import { OrderStatus, OrderType } from '../../domain/entities/order.entity';

// ── Order Item ────────────────────────────────────────────────────────────────

export class OrderLineProductDto {
  @ApiProperty() id: string;
  @ApiProperty() sku: string;
  @ApiProperty() name: string;
  @ApiPropertyOptional() barcode: string | null;
}

export class OrderItemResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() tenantId: string;
  @ApiProperty() orderId: string;
  @ApiProperty() productId: string;
  @ApiPropertyOptional({ type: OrderLineProductDto }) product?: OrderLineProductDto;
  @ApiPropertyOptional() inventoryItemId: string | null;
  @ApiProperty({ enum: OrderItemStatus }) status: OrderItemStatus;
  @ApiProperty() requestedQuantity: number;
  @ApiProperty() allocatedQuantity: number;
  @ApiProperty() pickedQuantity: number;
  @ApiPropertyOptional({ description: 'Units already shipped. Only in the answer for one order.' })
  shippedQuantity?: number;
  @ApiPropertyOptional() unitPrice: number | null;
  @ApiPropertyOptional() notes: string | null;
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}

// ── Receipt history ───────────────────────────────────────────────────────────

export class OrderReceiptDto {
  @ApiProperty() id: string;
  @ApiProperty() orderItemId: string;
  @ApiProperty() sku: string;
  @ApiProperty() productName: string;
  @ApiProperty() expectedQuantity: number;
  @ApiProperty({ description: '0 for a refusal: the worker could not receive the rest.' })
  accepted: number;
  @ApiProperty({ description: 'Still missing after this receipt; negative means a surplus.' })
  discrepancy: number;
  @ApiProperty({ description: 'The line was closed early, the discrepancy is its shortage.' })
  closesLine: boolean;
  @ApiPropertyOptional({ description: 'Reason given on the terminal.' }) note: string | null;
  @ApiPropertyOptional() lotNumber: string | null;
  @ApiPropertyOptional() serialNumber: string | null;
  @ApiPropertyOptional() expiryDate: string | null;
  @ApiPropertyOptional() performedByName: string | null;
  @ApiPropertyOptional() createdAt: Date | null;
}

// ── Order ─────────────────────────────────────────────────────────────────────

export class OrderResponseDto {
  @ApiProperty() id: string;
  @ApiProperty() tenantId: string;
  @ApiProperty() warehouseId: string;
  @ApiProperty() orderNumber: string;
  @ApiProperty({ enum: OrderType }) type: OrderType;
  @ApiProperty({ enum: OrderStatus }) status: OrderStatus;
  @ApiPropertyOptional() customerName: string | null;
  @ApiPropertyOptional() customerEmail: string | null;
  @ApiPropertyOptional() customerPhone: string | null;
  @ApiPropertyOptional({ type: Object }) shippingAddress: Record<string, unknown> | null;
  @ApiPropertyOptional() notes: string | null;
  @ApiProperty() priority: number;
  @ApiPropertyOptional() expectedAt: Date | null;
  @ApiPropertyOptional() confirmedAt: Date | null;
  @ApiPropertyOptional() shippedAt: Date | null;
  @ApiPropertyOptional() deliveredAt: Date | null;
  @ApiPropertyOptional() cancelledAt: Date | null;
  @ApiPropertyOptional() createdBy: string | null;
  @ApiPropertyOptional() confirmedBy: string | null;
  @ApiProperty({ type: Object }) metadata: Record<string, unknown>;
  @ApiPropertyOptional({ type: [OrderItemResponseDto] }) items?: OrderItemResponseDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;
}
