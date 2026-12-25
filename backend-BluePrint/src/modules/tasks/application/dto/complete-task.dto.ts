import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';

export class CompleteTaskDto {
  @ApiPropertyOptional({ description: 'Optional completion notes or scan confirmation details.' })
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Scanned inventory item (PUT_AWAY, COUNT).' })
  @IsOptional()
  @IsUUID()
  inventoryItemId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Scanned product (RECEIVE tasks without a product).',
  })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Scanned cell: receiving cell (RECEIVE) or destination (PUT_AWAY).',
  })
  @IsOptional()
  @IsUUID()
  cellId?: string;

  @ApiPropertyOptional({
    description: 'COUNT: stock quantity the worker saw when scanning the item.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedQuantity?: number;

  @ApiPropertyOptional({
    description:
      'Quantity really received, placed, moved, picked or shipped (not above the task), or counted for COUNT.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  quantity?: number;

  @ApiPropertyOptional({ description: 'RECEIVE: lot of the received goods.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  lotNumber?: string;

  @ApiPropertyOptional({ description: 'RECEIVE: serial number. A serial item is one unit.' })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  serialNumber?: string;

  @ApiPropertyOptional({ description: 'RECEIVE: expiry date, YYYY-MM-DD.' })
  @IsOptional()
  @IsDateString()
  expiryDate?: string;
}
