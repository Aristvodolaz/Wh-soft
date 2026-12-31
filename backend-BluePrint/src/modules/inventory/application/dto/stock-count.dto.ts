import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  IsUUID,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateStockCountDto {
  @ApiProperty({ format: 'uuid', description: 'Idempotency key: it becomes the id of the sheet.' })
  @IsUUID()
  commandId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  warehouseId: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Count one zone. Omit for the whole warehouse.',
  })
  @IsOptional()
  @IsUUID()
  zoneId?: string;
}

export class StockCountEntryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  lineId: string;

  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  countedQuantity: number;

  @ApiProperty({
    minimum: 0,
    description: 'System quantity the person saw. A different current stock refuses the entry.',
  })
  @IsInt()
  @Min(0)
  expectedQuantity: number;
}

export class RecordStockCountDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  warehouseId: string;

  @ApiProperty({ type: [StockCountEntryDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(1000)
  @ValidateNested({ each: true })
  @Type(() => StockCountEntryDto)
  entries: StockCountEntryDto[];
}

export class StockCountCommandDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  warehouseId: string;
}

export class StockCountDto {
  @ApiProperty() id: string;
  @ApiProperty() warehouseId: string;
  @ApiPropertyOptional() zoneId: string | null;
  @ApiPropertyOptional() zoneCode: string | null;
  @ApiProperty({ enum: ['OPEN', 'CLOSED', 'CANCELLED'] }) status: 'OPEN' | 'CLOSED' | 'CANCELLED';
  @ApiProperty() createdAt: Date;
  @ApiPropertyOptional() createdBy: string | null;
  @ApiPropertyOptional() closedAt: Date | null;
  @ApiPropertyOptional() closedBy: string | null;
  @ApiProperty() lines: number;
  @ApiProperty() counted: number;
  @ApiProperty({ description: 'Lines where the counted quantity differs from the system.' })
  discrepancies: number;
}

export class StockCountLineDto {
  @ApiProperty() id: string;
  @ApiProperty() inventoryItemId: string;
  @ApiProperty() sku: string;
  @ApiProperty() productName: string;
  @ApiPropertyOptional() cellCode: string | null;
  @ApiPropertyOptional() lotNumber: string | null;
  @ApiPropertyOptional() serialNumber: string | null;
  @ApiPropertyOptional() expiryDate: string | null;
  @ApiProperty() expectedQuantity: number;
  @ApiProperty({
    description:
      'Current system quantity. It differs from expected when stock moved after the snapshot.',
  })
  currentQuantity: number;
  @ApiPropertyOptional() countedQuantity: number | null;
  @ApiPropertyOptional() countedAt: Date | null;
}

export class StockCountDetailsDto extends StockCountDto {
  @ApiProperty({ type: [StockCountLineDto] }) items: StockCountLineDto[];
}
