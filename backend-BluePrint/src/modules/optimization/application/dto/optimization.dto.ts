import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

// ── Replenishment ───────────────────────────────────────────────────────────────

export class ReplenishmentQueryDto {
  @ApiPropertyOptional({ default: 90, description: 'Training window for the model, days.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(14)
  @Max(365)
  windowDays?: number;

  @ApiPropertyOptional({
    description: 'Replenishment lead time, hours. Default: the setting of the warehouse.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  leadTimeHours?: number;

  @ApiPropertyOptional({
    description: 'Safety margin, hours. Default: the setting of the warehouse.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  safetyHours?: number;
}

export class ReplenishmentSettingsDto {
  @ApiProperty({ description: 'Create replenishment tasks automatically for this warehouse.' })
  @IsBoolean()
  autoEnabled: boolean;

  @ApiProperty({ example: 24, description: 'How long before the cell is empty, hours.' })
  @IsInt()
  @Min(1)
  @Max(336)
  leadTimeHours: number;

  @ApiProperty({ example: 12, description: 'Safety margin, hours.' })
  @IsInt()
  @Min(0)
  @Max(336)
  safetyHours: number;
}

// ── Slotting ────────────────────────────────────────────────────────────────────

export class SlottingQueryDto {
  @ApiPropertyOptional({
    default: 10,
    description: 'Min. travel saving (m / window) to relocate an X-class SKU.',
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  minSavingsM?: number;

  @ApiPropertyOptional({ default: 3, description: 'Distance between aisles, m.' })
  @IsOptional()
  @Type(() => Number)
  @IsPositive()
  aisleSpacing?: number;

  @ApiPropertyOptional({ default: 1.2, description: 'Bay length, m.' })
  @IsOptional()
  @Type(() => Number)
  @IsPositive()
  bayLength?: number;
}

export class SlottingSettingsDto {
  @ApiProperty({ example: 80, description: 'Class A covers this share of picks, %.' })
  @IsInt()
  @Min(1)
  @Max(98)
  abcAPct: number;

  @ApiProperty({ example: 95, description: 'Classes A and B cover this share of picks, %.' })
  @IsInt()
  @Min(2)
  @Max(99)
  abcBPct: number;

  @ApiProperty({ example: 50, description: 'Class X: weekly demand varies up to this, %.' })
  @IsInt()
  @Min(1)
  @Max(499)
  xyzXPct: number;

  @ApiProperty({ example: 100, description: 'Class Y: weekly demand varies up to this, %.' })
  @IsInt()
  @Min(2)
  @Max(500)
  xyzYPct: number;

  @ApiProperty({ example: 15, description: 'A unit heavier than this is heavy, kg.' })
  @IsNumber({ maxDecimalPlaces: 1 })
  @Min(0.1)
  @Max(10_000)
  heavyKg: number;

  @ApiProperty({ example: 2, description: 'The highest level for heavy goods.' })
  @IsInt()
  @Min(1)
  @Max(50)
  maxHeavyLevel: number;

  @ApiProperty({ example: 2, description: 'Golden zone: from this level.' })
  @IsInt()
  @Min(1)
  @Max(50)
  goldenFrom: number;

  @ApiProperty({ example: 3, description: 'Golden zone: up to this level.' })
  @IsInt()
  @Min(1)
  @Max(50)
  goldenTo: number;
}

export class ValidatePlacementDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  cellId: string;
}

export class ApplySlottingDto extends SlottingQueryDto {
  @ApiPropertyOptional({
    description: 'Max number of TRANSFER tasks to create (best savings first).',
    default: 20,
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;

  @ApiPropertyOptional({ description: 'When true, return the plan id and create no tasks.' })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({
    description: 'Fingerprint from a previous dry run. A mismatch is a stale plan.',
  })
  @IsOptional()
  @IsString()
  planId?: string;
}

// ── Workforce ───────────────────────────────────────────────────────────────────

export class WorkloadQueryDto {
  @ApiPropertyOptional({ default: 480, description: 'Shift length, minutes.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(60)
  @Max(720)
  shiftMinutes?: number;

  @ApiPropertyOptional({ default: 45, description: 'Breaks per shift, minutes.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  breakMinutes?: number;

  @ApiPropertyOptional({ default: 0.85, description: 'Share of the shift spent on tasks (0..1).' })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.3)
  @Max(1)
  utilization?: number;
}

export class LiveQueryDto {
  @ApiPropertyOptional({ default: 15, description: 'Warn after this many minutes without a task.' })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(5)
  @Max(240)
  idleMinutes?: number;
}

// ── Loading ─────────────────────────────────────────────────────────────────────

export class VehicleDto {
  @ApiProperty({ description: 'Cargo space length, cm' }) @IsPositive() @IsNumber() length: number;
  @ApiProperty({ description: 'Cargo space width, cm' }) @IsPositive() @IsNumber() width: number;
  @ApiProperty({ description: 'Cargo space height, cm' }) @IsPositive() @IsNumber() height: number;
  @ApiProperty({ description: 'Max payload, kg' }) @IsPositive() @IsNumber() maxPayloadKg: number;

  @ApiPropertyOptional({ description: 'Front axle position from the front wall, cm' })
  @IsOptional()
  @IsNumber()
  frontAxleX?: number;
  @ApiPropertyOptional({ description: 'Rear axle position from the front wall, cm' })
  @IsOptional()
  @IsNumber()
  rearAxleX?: number;
  @ApiPropertyOptional() @IsOptional() @IsPositive() @IsNumber() maxFrontAxleKg?: number;
  @ApiPropertyOptional() @IsOptional() @IsPositive() @IsNumber() maxRearAxleKg?: number;
  @ApiPropertyOptional({ description: 'Empty vehicle weight, kg' })
  @IsOptional()
  @Min(0)
  @IsNumber()
  tareKg?: number;
  @ApiPropertyOptional({ description: 'Empty vehicle COG, cm from the front wall' })
  @IsOptional()
  @IsNumber()
  tareCogX?: number;
  @ApiPropertyOptional({ default: 0.15 })
  @IsOptional()
  @Min(0.01)
  @Max(0.5)
  @IsNumber()
  cogToleranceX?: number;
  @ApiPropertyOptional({ default: 0.1 })
  @IsOptional()
  @Min(0.01)
  @Max(0.5)
  @IsNumber()
  cogToleranceY?: number;
}

export class CargoItemDto {
  @ApiProperty() @IsString() id: string;
  @ApiPropertyOptional() @IsOptional() @IsString() label?: string;
  @ApiProperty({ description: 'cm' }) @IsPositive() @IsNumber() l: number;
  @ApiProperty({ description: 'cm' }) @IsPositive() @IsNumber() w: number;
  @ApiProperty({ description: 'cm' }) @IsPositive() @IsNumber() h: number;
  @ApiProperty({ description: 'kg' }) @IsPositive() @IsNumber() weightKg: number;
  @ApiProperty({ description: 'Delivery sequence on the route, 1 = first drop' })
  @IsInt()
  @Min(1)
  stop: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() thisSideUp?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() fragile?: boolean;
  @ApiPropertyOptional({ description: 'kg allowed on top' })
  @IsOptional()
  @Min(0)
  @IsNumber()
  maxLoadAboveKg?: number;
}

export class RouteOrderDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() orderId: string;
  @ApiProperty({ description: 'Position of this order’s delivery point on the route (1 = first)' })
  @IsInt()
  @Min(1)
  stop: number;
}

export class LoadingPlanDto {
  @ApiProperty({ type: VehicleDto })
  @ValidateNested()
  @Type(() => VehicleDto)
  vehicle: VehicleDto;

  @ApiPropertyOptional({
    type: [CargoItemDto],
    description: 'Explicit cargo. Either `cargo` or `orders` is required.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => CargoItemDto)
  cargo?: CargoItemDto[];

  @ApiPropertyOptional({
    type: [RouteOrderDto],
    description: 'Orders loaded onto the vehicle, with their route stop.',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => RouteOrderDto)
  orders?: RouteOrderDto[];

  @ApiPropertyOptional({ default: 5000, description: 'Compute budget, ms (max 5000).' })
  @IsOptional()
  @IsInt()
  @Min(50)
  @Max(5000)
  timeLimitMs?: number;
}

export class AxlesDto {
  @ApiProperty({ description: 'From the front wall, cm; may be negative' })
  @IsNumber()
  frontAxleX: number;
  @ApiProperty({ description: 'From the front wall, cm' }) @IsNumber() rearAxleX: number;
  @ApiPropertyOptional() @IsOptional() @IsPositive() @IsNumber() maxFrontAxleKg?: number;
  @ApiPropertyOptional() @IsOptional() @IsPositive() @IsNumber() maxRearAxleKg?: number;
  @ApiPropertyOptional({ description: 'Empty vehicle, kg' })
  @IsOptional()
  @Min(0)
  @IsNumber()
  tareKg?: number;
  @ApiPropertyOptional({ description: 'cm from the front wall' })
  @IsOptional()
  @IsNumber()
  tareCogX?: number;
}

/** Limits keep a typing mistake (metres or millimetres for centimetres) out of the catalogue. */
export class SaveVehicleDto {
  @ApiProperty() @IsString() @Matches(/\S/) @MaxLength(100) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(20) plate?: string;
  @ApiProperty({ description: 'cm' }) @IsNumber() @Min(50) @Max(2000) length: number;
  @ApiProperty({ description: 'cm' }) @IsNumber() @Min(50) @Max(400) width: number;
  @ApiProperty({ description: 'cm' }) @IsNumber() @Min(50) @Max(400) height: number;
  @ApiProperty({ description: 'kg' }) @IsNumber() @Min(50) @Max(60000) maxPayloadKg: number;
  @ApiPropertyOptional({ type: AxlesDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AxlesDto)
  axles?: AxlesDto;
}

export class LoadingTaskDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() vehicleId: string;

  @ApiProperty({ type: [RouteOrderDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => RouteOrderDto)
  orders: RouteOrderDto[];

  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() assignedTo?: string;

  @ApiPropertyOptional({ description: 'Only calculate, create nothing' })
  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;

  @ApiPropertyOptional({ description: 'Create despite balance or axle warnings' })
  @IsOptional()
  @IsBoolean()
  acceptWarnings?: boolean;
}
