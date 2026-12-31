import { Type } from 'class-transformer';
import {
  IsDateString,
  IsIn,
  IsOptional,
  IsString,
  Length,
  Matches,
  IsArray,
  ArrayMaxSize,
  IsUUID,
  IsInt,
  Min,
  Max,
  registerDecorator,
  ValidationOptions,
} from 'class-validator';
import { ASSIGNABLE_PLANS, AssignablePlan, PLAN_MODULES, PlanModule } from '../domain/plan';
import { INDUSTRY_PROFILES } from '../domain/provisioning';
import {
  isValidTimeZone,
  TRIAL_EXTENSION_PRESETS,
  TrialExtensionPreset,
} from '../domain/trial-calendar';
import { PLATFORM_ROLES, PlatformRole } from '../domain/platform-permissions';

export class CreateOrganizationDto {
  @IsString() @Length(2, 255) name!: string;

  @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+){0,62}$/) @Length(2, 100) slug!: string;

  @IsIn(['MICRO', 'BUSINESS', 'WMS']) operationalProfile!: string;

  @IsIn([...INDUSTRY_PROFILES]) industryProfile!: string;

  @IsOptional() @IsArray() @ArrayMaxSize(64) @IsString({ each: true }) capabilities?: string[];

  @IsString() @Matches(/^[A-Za-z0-9_-]{8,64}$/) provisioningKey!: string;
}

/** Unknown zone names are a client error (400), never a 500 from Intl inside the transaction. */
function IsIanaTimeZone(options?: ValidationOptions) {
  return (target: object, propertyName: string) =>
    registerDecorator({
      name: 'isIanaTimeZone',
      target: target.constructor,
      propertyName,
      options: {
        message: 'timeZone must be a valid IANA time zone, e.g. Europe/Moscow',
        ...options,
      },
      validator: { validate: (v: unknown) => typeof v === 'string' && isValidTimeZone(v) },
    });
}

export class ActivateOrganizationDto {
  @IsOptional() @IsString() @Length(1, 64) @IsIanaTimeZone() timeZone?: string;
}

export class ChangeTimeZoneDto {
  @IsString() @Length(1, 64) @IsIanaTimeZone() timeZone!: string;
  @IsString() @Length(3, 500) reason!: string;
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9_-]{8,64}$/) idempotencyKey?: string;
}

export class InviteAdministratorDto {
  @IsString() @Length(3, 255) email!: string;
  @IsString() @Length(1, 100) firstName!: string;
  @IsString() @Length(1, 100) lastName!: string;
}

export class ListOrganizationsQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) page: number = 1;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) pageSize: number = 25;
  @IsOptional() @IsString() @Length(1, 100) search?: string;
}

export class ReasonDto {
  @IsString() @Length(3, 500) reason!: string;
}

export class GrantPlatformRoleDto {
  @IsUUID() userId!: string;
  @IsIn([...PLATFORM_ROLES]) role!: PlatformRole;
  @IsString() @Length(3, 500) reason!: string;
}

export class AcceptInvitationDto {
  @IsString() @Length(20, 128) token!: string;
  @IsString() @Length(12, 128) password!: string;
}

const idempotencyKey = /^[A-Za-z0-9_-]{8,64}$/;

export const SUBSCRIPTION_TARGETS = ['ACTIVE', 'READ_ONLY', 'SUSPENDED'] as const;
export type SubscriptionTarget = (typeof SUBSCRIPTION_TARGETS)[number];

export class ChangeSubscriptionDto {
  @IsIn([...SUBSCRIPTION_TARGETS]) status!: SubscriptionTarget;
  @IsString() @Length(3, 500) reason!: string;
  @IsOptional() @IsString() @Matches(idempotencyKey) idempotencyKey?: string;
}

export class ResumeSubscriptionDto {
  @IsString() @Length(3, 500) reason!: string;
  @IsOptional() @IsString() @Matches(idempotencyKey) idempotencyKey?: string;
}

export class AssignPlanDto {
  @IsIn([...ASSIGNABLE_PLANS]) plan!: AssignablePlan;
  /** Only for STARTER, which includes at most two modules. Other plans include all of them. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(PLAN_MODULES.length)
  @IsIn([...PLAN_MODULES], { each: true })
  modules?: PlanModule[];
  @IsString() @Length(3, 500) reason!: string;
  @IsOptional() @IsString() @Matches(idempotencyKey) idempotencyKey?: string;
}

/** Text of the licence file. */
export class ActivateLicenseDto {
  @IsString() @Length(20, 8000) license!: string;
  @IsString() @Length(3, 500) reason!: string;
}

/** Either a preset or an explicit end date, never both (checked by the service). */
export class ExtendTrialDto {
  @IsOptional() @IsIn([...TRIAL_EXTENSION_PRESETS]) preset?: TrialExtensionPreset;
  @IsOptional() @IsDateString() until?: string;
  @IsString() @Length(3, 500) reason!: string;
  @IsOptional() @IsString() @Matches(idempotencyKey) idempotencyKey?: string;
}
