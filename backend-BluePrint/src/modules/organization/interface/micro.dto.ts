import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ProductUnit } from '../../inventory/domain/entities/product.entity';

/** Whole units only: inventory quantities are integers in the schema. */
export const MAX_COMMAND_QUANTITY = 1_000_000;

export class CreateMicroProductDto {
  @ApiProperty({ format: 'uuid', description: 'Client-generated. A repeated key changes nothing.' })
  @IsUUID()
  idempotencyKey: string;

  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(255) name: string;

  @ApiPropertyOptional({ description: 'Generated when omitted.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  sku?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() @IsNotEmpty() @MaxLength(100) barcode?: string;

  @ApiPropertyOptional({ enum: ProductUnit }) @IsOptional() @IsEnum(ProductUnit) unit?: ProductUnit;

  @ApiProperty({ description: 'Whole units, 0 or more.' })
  @IsInt()
  @Min(0)
  @Max(MAX_COMMAND_QUANTITY)
  openingBalance: number;

  @ApiPropertyOptional({ description: 'Low-stock threshold in whole units. 0 or omitted: none.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_COMMAND_QUANTITY)
  lowStockThreshold?: number;

  @ApiPropertyOptional({ format: 'uuid', description: 'Zone for the opening balance.' })
  @IsOptional()
  @IsUUID()
  zoneId?: string;
}

export class CreateMicroZoneDto {
  @ApiProperty() @IsString() @IsNotEmpty() @MaxLength(100) name: string;

  @ApiProperty({
    description: 'Latin letters, digits and hyphens, up to 20 characters. Printed on the label.',
  })
  @IsString()
  @IsNotEmpty()
  @MaxLength(20)
  code: string;
}

export class AddMicroRacksDto {
  @ApiProperty({ minimum: 1, maximum: 50 }) @IsInt() @Min(1) @Max(50) racks: number;

  @ApiProperty({ minimum: 1, maximum: 20 }) @IsInt() @Min(1) @Max(20) levels: number;

  @ApiProperty({ minimum: 1, maximum: 50 }) @IsInt() @Min(1) @Max(50) cellsPerLevel: number;
}

export class MicroStockDto {
  @ApiProperty({ format: 'uuid', description: 'Client-generated. A repeated key changes nothing.' })
  @IsUUID()
  idempotencyKey: string;

  @ApiProperty({ description: 'Whole units, 1 or more.' })
  @IsInt()
  @Min(1)
  @Max(MAX_COMMAND_QUANTITY)
  quantity: number;

  @ApiPropertyOptional({ description: 'Receive: note. Issue: reason.' })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  note?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Zone to receive into or issue from. Omitted: shared location.',
  })
  @IsOptional()
  @IsUUID()
  zoneId?: string;
}
