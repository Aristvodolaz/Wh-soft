import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import { ListPageDto } from '../../../../shared/dto/list-page.dto';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { Roles } from '../../../../shared/decorators/roles.decorator';
import { WarehouseSelfScoped } from '../../../../shared/decorators/warehouse-self-scoped.decorator';
import { RolesGuard } from '../../../../shared/guards/roles.guard';
import { isEmployeeVisible } from '../../../../shared/tenant/employee-visibility';
import { Role } from '../../../../shared/types/role.enum';
import { UserResponseDto } from '../../application/dto/user-response.dto';
import { UserRepository } from '../../infrastructure/repositories/user.repository';
import {
  includesTerm,
  ListQuery,
  sliceList,
} from '../../../inventory/application/services/movement-page';

@ApiTags('users')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller('users')
export class UsersController {
  constructor(private readonly userRepository: UserRepository) {}

  @Get()
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'Список пользователей организации' })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'includeInactive', required: false, description: 'true: и отключённые' })
  @ApiOkResponse({ type: ListPageDto })
  async listUsers(
    @CurrentUser() user: JwtPayload,
    @Query('search') search?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
    @Query('includeInactive') includeInactive?: string,
  ): Promise<{ items: UserResponseDto[]; nextCursor: string | null }> {
    const users = await this.userRepository.findAllByTenant(
      user.tenantId,
      includeInactive === 'true',
    );
    const allowed = user.read_warehouses;
    const attached = allowed ? await this.userRepository.attachedWarehouses(user.tenantId) : null;
    const visible = users.filter(
      (u) =>
        u.id === user.sub ||
        isEmployeeVisible(allowed, {
          readIds: u.readWarehouseIds,
          attachedIds: attached?.get(u.id) ?? [],
        }),
    );
    const mapped = visible.map((u) => ({
      id: u.id,
      email: u.email,
      firstName: u.firstName,
      lastName: u.lastName,
      role: u.role,
      isActive: u.isActive,
      // A reader limited to some warehouses learns nothing about the others, as on the employee card.
      readWarehouseIds: u.readWarehouseIds?.filter((id) => allowed?.includes(id) ?? true) ?? null,
      lastLoginAt: u.lastLoginAt,
      createdAt: u.createdAt,
    }));
    const query: ListQuery = {
      search,
      cursor,
      limit: limit === undefined ? undefined : Number(limit),
    };
    if (query.limit !== undefined && !Number.isInteger(query.limit)) query.limit = undefined;
    try {
      return sliceList(mapped, query, (row) =>
        includesTerm(search, [row.email, row.firstName, row.lastName]),
      );
    } catch {
      throw AppException.unprocessable('Invalid list cursor');
    }
  }
}
