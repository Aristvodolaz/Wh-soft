import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import { Roles } from '../../../../shared/decorators/roles.decorator';
import { RolesGuard } from '../../../../shared/guards/roles.guard';
import { RequirePlanModule } from '../../../../shared/subscription/subscription.decorators';
import { Role } from '../../../../shared/types/role.enum';
import { PlanModule } from '../../../organization/domain/plan';
import { ApplyDistributionDto, EmployeeCardQueryDto } from '../../application/dto/workforce.dto';
import { DispatchService } from '../../application/services/dispatch.service';
import { EmployeeCardService } from '../../application/services/employee-card.service';

/** The load forecast and the live panel are in OptimizationController. */
@ApiTags('optimization')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
@Controller('optimization')
export class WorkforceController {
  constructor(
    private readonly dispatch: DispatchService,
    private readonly cards: EmployeeCardService,
  ) {}

  @Get('warehouses/:warehouseId/workforce/employees/:userId')
  @RequirePlanModule(PlanModule.WORKFORCE)
  @ApiOperation({
    summary: 'Карточка сотрудника на складе',
    description:
      'Смены, выполненные и проваленные задания, среднее время, личный коэффициент, динамика по неделям и сравнение с нормой. ' +
      'Если заданий мало, показатель равен null.',
  })
  card(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Query() q: EmployeeCardQueryDto,
  ) {
    return this.cards.card(user.tenantId, warehouseId, userId, q.days, user.read_warehouses);
  }

  @Get('warehouses/:warehouseId/workforce/distribution')
  @RequirePlanModule(PlanModule.WORKFORCE)
  @ApiOperation({
    summary: 'Предложение: кому отдать свободные задания',
    description:
      'Учитывает роль, склад, смену, загрузку, личный коэффициент, приоритет и срок. Ничего не меняет.',
  })
  proposeDistribution(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
  ) {
    return this.dispatch.propose(user.tenantId, warehouseId);
  }

  @Post('warehouses/:warehouseId/workforce/distribution')
  @RequirePlanModule(PlanModule.WORKFORCE)
  @HttpCode(200)
  @ApiOperation({
    summary: 'Назначить задания по предложению',
    description:
      'Одной транзакцией. Задания, которые уже кто-то взял, не меняются и возвращаются в skipped.',
  })
  applyDistribution(
    @CurrentUser() user: JwtPayload,
    @Param('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Body() dto: ApplyDistributionDto,
  ) {
    return this.dispatch.apply(
      { tenantId: user.tenantId, id: user.sub },
      warehouseId,
      dto.assignments,
    );
  }
}
