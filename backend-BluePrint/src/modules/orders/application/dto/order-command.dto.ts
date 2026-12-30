import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';

export class PickLineDto {
  @Type(() => Object)
  @ApiProperty({ description: 'Idempotency key for this pick.' })
  @Type(() => Object)
  @IsString()
  @IsNotEmpty()
  commandId: string;

  @ApiProperty({ description: 'SKU or barcode scanned from the order line.' })
  @IsString()
  @IsNotEmpty()
  barcode: string;

  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  quantity: number;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  orderItemId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  inventoryItemId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  cellId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  lotNumber?: string;
}

export class ReceiveLineDto {
  @Type(() => Object)
  @ApiProperty({ description: 'Idempotency key for this receipt.' })
  @Type(() => Object)
  @IsString()
  @IsNotEmpty()
  commandId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  warehouseId: string;

  @ApiProperty()
  @IsInt()
  actualQuantity: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  lotNumber?: string;

  @ApiPropertyOptional({ description: 'ISO date (YYYY-MM-DD).' })
  @IsOptional()
  @IsDateString()
  expiryDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  serialNumber?: string;

  @ApiPropertyOptional({
    description:
      'The rest of the line will not come. Without it the line stays open for the next lot.',
  })
  @IsOptional()
  @IsBoolean()
  closeLine?: boolean;
}

export class PlaceReceiptDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  warehouseId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  inventoryItemId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  cellId: string;
}
