import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, MaxLength, Min } from 'class-validator';

export const PICK_ERROR_TYPES = [
  'MIX_UP',
  'SHORTAGE',
  'SURPLUS',
  'WRONG_ITEM',
  'WRONG_LOT',
  'WRONG_SERIAL',
] as const;
export const PICK_ERROR_STAGES = ['AFTER_PICKING', 'CONTROL', 'AFTER_SHIPMENT'] as const;

export class RegisterPickErrorDto {
  @ApiProperty({ format: 'uuid', description: 'The pick the mistake was found in.' })
  @IsUUID()
  pickId: string;

  @ApiProperty({ enum: PICK_ERROR_TYPES })
  @IsIn(PICK_ERROR_TYPES)
  type: (typeof PICK_ERROR_TYPES)[number];

  @ApiProperty({ enum: PICK_ERROR_STAGES, description: 'When the mistake was found.' })
  @IsIn(PICK_ERROR_STAGES)
  stage: (typeof PICK_ERROR_STAGES)[number];

  @ApiProperty({ minimum: 1, description: 'Units with the mistake.' })
  @IsInt()
  @Min(1)
  quantity: number;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class OrderPickDto {
  @ApiProperty() id: string;
  @ApiProperty() orderItemId: string;
  @ApiProperty() sku: string;
  @ApiProperty() productName: string;
  @ApiProperty() quantity: number;
  @ApiProperty() shippedQuantity: number;
  @ApiPropertyOptional() cellCode: string | null;
  @ApiPropertyOptional() lotNumber: string | null;
  @ApiPropertyOptional() serialNumber: string | null;
  @ApiPropertyOptional({ description: 'The task behind the pick; null for a pick from the web.' })
  taskId: string | null;
  @ApiProperty() createdAt: Date;
}

export class PickErrorDto {
  @ApiProperty() id: string;
  @ApiProperty() orderItemId: string;
  @ApiProperty() pickId: string;
  @ApiProperty() sku: string;
  @ApiProperty() productName: string;
  @ApiProperty({ enum: PICK_ERROR_TYPES }) type: (typeof PICK_ERROR_TYPES)[number];
  @ApiProperty({ enum: PICK_ERROR_STAGES }) stage: (typeof PICK_ERROR_STAGES)[number];
  @ApiProperty() quantity: number;
  @ApiPropertyOptional() note: string | null;
  @ApiPropertyOptional({ description: 'Who registered it, not who made it.' })
  registeredByName: string | null;
  @ApiProperty() createdAt: Date;
}

export class PickErrorsDto {
  @ApiProperty({ type: [OrderPickDto] }) picks: OrderPickDto[];
  @ApiProperty({ type: [PickErrorDto] }) errors: PickErrorDto[];
}
