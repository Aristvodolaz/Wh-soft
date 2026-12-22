import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, IsUUID, Min } from 'class-validator';

export class CompleteTaskDto {
  @ApiPropertyOptional({ description: 'Optional completion notes or scan confirmation details.' })
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Scanned inventory item (PUT_AWAY, COUNT).' })
  @IsOptional()
  @IsUUID()
  inventoryItemId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Scanned product (RECEIVE tasks without a product).' })
  @IsOptional()
  @IsUUID()
  productId?: string;

  @ApiPropertyOptional({ format: 'uuid', description: 'Scanned cell: receiving cell (RECEIVE) or destination (PUT_AWAY).' })
  @IsOptional()
  @IsUUID()
  cellId?: string;

  @ApiPropertyOptional({ description: 'COUNT: stock quantity the worker saw when scanning the item.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedQuantity?: number;

  @ApiPropertyOptional({ description: 'Received / placed quantity, or counted quantity for COUNT.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  quantity?: number;
}
