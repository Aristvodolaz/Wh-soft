import { Controller, Get, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TenantId } from '../../../shared/decorators/tenant.decorator';
import { Roles } from '../../../shared/decorators/roles.decorator';
import { WarehouseSelfScoped } from '../../../shared/decorators/warehouse-self-scoped.decorator';
import { RolesGuard } from '../../../shared/guards/roles.guard';
import { Role } from '../../../shared/types/role.enum';
import { OrganizationService } from '../application/organization.service';
import { CapabilityView } from '../domain/capability-view';

@ApiTags('organization')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller('organization')
export class OrganizationController {
  constructor(private readonly organization: OrganizationService) {}

  @Get('capabilities')
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER, Role.ANALYST)
  @ApiOperation({ summary: 'Effective capabilities of the caller organisation' })
  @ApiOkResponse({ description: 'Capability view for the tenant in the token' })
  getCapabilities(@TenantId() tenantId: string): Promise<CapabilityView> {
    return this.organization.getCapabilities(tenantId);
  }
}
