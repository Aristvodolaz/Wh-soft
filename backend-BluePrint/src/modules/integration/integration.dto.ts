import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { ProductUnit } from '../inventory/domain/entities/product.entity';

/** Not only spaces, and no NUL: PostgreSQL cannot store it and would answer 500, which a client repeats. */
const TEXT = /^(?=.*\S)[^\0]+$/s;

export class CreateKeyDto {
  @IsString() @Length(2, 100) name!: string;
  @IsOptional() @IsBoolean() canWrite?: boolean;
}

export class IntegrationProductDto {
  @IsString() @Matches(TEXT) @MaxLength(100) sku!: string;
  @IsString() @Matches(TEXT) @MaxLength(255) name!: string;
  @IsOptional() @IsString() @Length(1, 100) barcode?: string;
  @IsOptional() @IsEnum(ProductUnit) unit?: ProductUnit;
  /** Kilograms. */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) @Max(9_999_999) weight?: number;
  /** Cubic metres. */
  @IsOptional() @IsNumber({ maxDecimalPlaces: 3 }) @Min(0) @Max(9_999_999) volume?: number;
}

export class UpsertProductsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => IntegrationProductDto)
  items!: IntegrationProductDto[];
}

export class IntegrationOrderLineDto {
  @IsString() @Matches(TEXT) @MaxLength(100) sku!: string;
  @IsInt() @Min(1) @Max(1_000_000) quantity!: number;
}

export class IntegrationOrderDto {
  /** Number in the external system. It identifies the order: a repeated request creates nothing. */
  @IsString() @Matches(/^[^\s/][^/]{0,98}[^\s/]$/) number!: string;
  @IsString() @Length(1, 50) warehouse!: string;
  @IsIn(['INBOUND', 'OUTBOUND']) type!: 'INBOUND' | 'OUTBOUND';
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => IntegrationOrderLineDto)
  items!: IntegrationOrderLineDto[];
  @IsOptional() @IsString() @MaxLength(255) customerName?: string;
  @IsOptional() @IsDateString() expectedAt?: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
}

export class StockQueryDto {
  @IsOptional() @IsString() @Length(1, 50) warehouse?: string;
  /** The last SKU of the previous page. */
  @IsOptional() @IsString() @MaxLength(100) after?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) limit?: number;
}

export class LogQueryDto {
  /** true: only errors that no later successful request has settled. */
  @IsOptional() @IsIn(['true', 'false']) errors?: string;
  @IsOptional() @Matches(/^\d{1,18}$/) before?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

export class OrderFeedQueryDto {
  /** `nextCursor` of the previous answer. Without it the feed starts from the beginning. */
  @IsOptional() @IsString() @MaxLength(100) cursor?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) limit?: number;
}
