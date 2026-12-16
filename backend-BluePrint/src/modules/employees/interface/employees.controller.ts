import { Body, Controller, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { IsEnum, IsOptional, IsString, IsUUID, Matches, MinLength } from 'class-validator';
import { CurrentUser, JwtPayload } from '../../../shared/decorators/current-user.decorator';
import { Roles } from '../../../shared/decorators/roles.decorator';
import { RolesGuard } from '../../../shared/guards/roles.guard';
import { Role } from '../../../shared/types/role.enum';
import { EmployeesService } from '../application/employees.service';

class CreateEmployeeDto {
  @IsString() email: string;
  @IsString() @MinLength(8) password: string;
  @IsOptional() @Matches(/^\d{4,6}$/) pin?: string;
  @IsString() firstName: string;
  @IsString() lastName: string;
  @IsEnum(Role) role: Role;
  @IsUUID() warehouseId: string;
}

class ProfileDto {
  @IsString() firstName: string;
  @IsString() lastName: string;
}

class RoleDto {
  @IsEnum(Role) role: Role;
}

class PinDto {
  @IsString() @Matches(/^\d{4,6}$/) pin: string;
}

class ShiftDto {
  @IsUUID() warehouseId: string;
  @IsString() startsAt: string;
  @IsString() endsAt: string;
}

@ApiTags('employees')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
@Controller('employees')
export class EmployeesController {
  constructor(private readonly employees: EmployeesService) {}

  @Post()
  create(@CurrentUser() actor: JwtPayload, @Body() dto: CreateEmployeeDto) {
    return this.employees.create(actor, dto);
  }

  @Patch(':id/profile')
  profile(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ProfileDto,
  ) {
    return this.employees.updateProfile(actor, id, dto);
  }

  @Patch(':id/role')
  role(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RoleDto,
  ) {
    return this.employees.changeRole(actor, id, dto.role);
  }

  @Post(':id/deactivate')
  deactivate(@CurrentUser() actor: JwtPayload, @Param('id', ParseUUIDPipe) id: string) {
    return this.employees.deactivate(actor, id);
  }

  @Post(':id/pin')
  pin(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PinDto,
  ) {
    return this.employees.setPin(actor, id, dto.pin);
  }

  @Post(':id/shifts')
  shift(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ShiftDto,
  ) {
    return this.employees.addShift(actor, id, dto);
  }
}
