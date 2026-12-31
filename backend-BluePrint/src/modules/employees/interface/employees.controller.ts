import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  ArrayNotEmpty,
  IsArray,
  IsEnum,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { CurrentUser, JwtPayload } from '../../../shared/decorators/current-user.decorator';
import { Roles } from '../../../shared/decorators/roles.decorator';
import { WarehouseSelfScoped } from '../../../shared/decorators/warehouse-self-scoped.decorator';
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

class WarehouseAccessDto {
  /** null opens every warehouse. The key is required, so an empty body cannot widen access. */
  @ValidateIf((dto: WarehouseAccessDto) => dto.warehouseIds !== null)
  @IsArray()
  @ArrayNotEmpty()
  @IsUUID(undefined, { each: true })
  warehouseIds: string[] | null;
}

class ShiftDto {
  @IsUUID() warehouseId: string;
  @IsISO8601() startsAt: string;
  @IsISO8601() endsAt: string;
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
  @WarehouseSelfScoped()
  profile(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ProfileDto,
  ) {
    return this.employees.updateProfile(actor, id, dto);
  }

  @Patch(':id/role')
  @WarehouseSelfScoped()
  role(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RoleDto,
  ) {
    return this.employees.changeRole(actor, id, dto.role);
  }

  @Post(':id/deactivate')
  @WarehouseSelfScoped()
  deactivate(@CurrentUser() actor: JwtPayload, @Param('id', ParseUUIDPipe) id: string) {
    return this.employees.deactivate(actor, id);
  }

  @Post(':id/activate')
  @WarehouseSelfScoped()
  activate(@CurrentUser() actor: JwtPayload, @Param('id', ParseUUIDPipe) id: string) {
    return this.employees.activate(actor, id);
  }

  @Post(':id/pin')
  @WarehouseSelfScoped()
  pin(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PinDto,
  ) {
    return this.employees.setPin(actor, id, dto.pin);
  }

  @Put(':id/warehouse-access')
  @HttpCode(204)
  @WarehouseSelfScoped()
  warehouseAccess(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: WarehouseAccessDto,
  ) {
    return this.employees.setWarehouseAccess(actor, id, dto.warehouseIds);
  }

  @Post(':id/shifts')
  shift(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ShiftDto,
  ) {
    return this.employees.addShift(actor, id, dto);
  }

  // The warehouse stays in the path so that per-warehouse access checks see it.
  @Delete(':id/warehouses/:warehouseId/shifts/:shiftId')
  @HttpCode(204)
  cancelShift(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Param('shiftId', ParseUUIDPipe) shiftId: string,
  ) {
    return this.employees.cancelShift(actor, id, warehouseId, shiftId);
  }

  @Put(':id/warehouses/:warehouseId')
  @HttpCode(204)
  attach(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
  ) {
    return this.employees.attach(actor, id, warehouseId);
  }

  @Delete(':id/warehouses/:warehouseId')
  @HttpCode(204)
  detach(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
  ) {
    return this.employees.detach(actor, id, warehouseId);
  }
}
