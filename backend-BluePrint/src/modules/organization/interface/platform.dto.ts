import { Type } from 'class-transformer';
import { IsIn, IsOptional, IsString, Length, Matches, IsArray, ArrayMaxSize, IsUUID, IsInt, Min, Max } from 'class-validator';
import { INDUSTRY_PROFILES } from '../domain/provisioning';
import { PLATFORM_ROLES, PlatformRole } from '../domain/platform-permissions';

export class CreateOrganizationDto {
  @IsString() @Length(2, 255) name!: string;

  @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+){0,62}$/) @Length(2, 100) slug!: string;

  @IsIn(['MICRO', 'BUSINESS', 'WMS']) operationalProfile!: string;

  @IsIn([...INDUSTRY_PROFILES]) industryProfile!: string;

  @IsOptional() @IsArray() @ArrayMaxSize(64) @IsString({ each: true }) capabilities?: string[];

  @IsString() @Matches(/^[A-Za-z0-9_-]{8,64}$/) provisioningKey!: string;
}

export class ActivateOrganizationDto {
  @IsOptional() @IsString() @Length(1, 64) timeZone?: string;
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
