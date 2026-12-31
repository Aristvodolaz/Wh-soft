import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayNotEmpty,
  IsArray,
  IsIn,
  IsOptional,
  IsUUID,
  ValidateNested,
} from 'class-validator';

/** One proposal and one application cover at most this many tasks, the most urgent ones first. */
export const MAX_DISTRIBUTED_TASKS = 1000;
export const CARD_PERIODS = [7, 30, 90] as const;

export class EmployeeCardQueryDto {
  @ApiPropertyOptional({ enum: CARD_PERIODS, default: 30, description: 'Days, today included.' })
  @IsOptional()
  @Type(() => Number)
  @IsIn(CARD_PERIODS)
  days?: (typeof CARD_PERIODS)[number];
}

export class EmployeeTasksDto {
  @ApiProperty() @IsUUID() userId: string;

  @ApiProperty({ type: [String] })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(MAX_DISTRIBUTED_TASKS)
  @IsUUID(undefined, { each: true })
  taskIds: string[];
}

export class ApplyDistributionDto {
  @ApiProperty({ type: [EmployeeTasksDto] })
  @IsArray()
  @ArrayNotEmpty()
  @ArrayMaxSize(MAX_DISTRIBUTED_TASKS)
  @ValidateNested({ each: true })
  @Type(() => EmployeeTasksDto)
  assignments: EmployeeTasksDto[];
}
