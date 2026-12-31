import { Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsInt, IsOptional, IsString, Min } from 'class-validator';

export class ShipOrderDto {
  @Type(() => Object)
  @ApiPropertyOptional({
    description: 'Idempotency key. A shipment command runs only when this is set.',
  })
  @IsOptional()
  @Type(() => Object)
  @IsString()
  commandId?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  allowPartial?: boolean;

  @ApiPropertyOptional({
    minimum: 1,
    description: 'Units to ship now. Omit to ship every picked unit not yet shipped.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  quantity?: number;
}
