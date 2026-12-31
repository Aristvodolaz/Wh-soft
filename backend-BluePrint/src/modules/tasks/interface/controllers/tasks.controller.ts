import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseArrayPipe,
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import { Roles } from '../../../../shared/decorators/roles.decorator';
import { WarehouseSelfScoped } from '../../../../shared/decorators/warehouse-self-scoped.decorator';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { RolesGuard } from '../../../../shared/guards/roles.guard';
import { Role } from '../../../../shared/types/role.enum';
import { TaskPriority, TaskStatus, TaskType } from '../../domain/entities/task.entity';
import { TasksService } from '../../application/services/tasks.service';
import { TaskActor } from '../../application/policies/task-access.policy';
import { AssignTaskDto } from '../../application/dto/assign-task.dto';
import { CompleteTaskDto } from '../../application/dto/complete-task.dto';
import { CreateTaskDto } from '../../application/dto/create-task.dto';
import { TaskResponseDto } from '../../application/dto/task-response.dto';
import { ListPageDto } from '../../../../shared/dto/list-page.dto';

@ApiTags('tasks')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller('tasks')
export class TasksController {
  constructor(private readonly tasksService: TasksService) {}

  // ── List / Query ──────────────────────────────────────────────────────────────

  @Get()
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'Список всех задач (вид для менеджера)' })
  @ApiQuery({ name: 'warehouseId', type: String, required: false })
  @ApiQuery({ name: 'type', enum: TaskType, required: false })
  @ApiQuery({ name: 'status', required: false, description: 'Один или несколько через запятую' })
  @ApiQuery({ name: 'priority', enum: TaskPriority, required: false })
  @ApiQuery({ name: 'assignedTo', required: false })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiOkResponse({ type: ListPageDto })
  listTasks(
    @CurrentUser() user: JwtPayload,
    @Query('warehouseId') warehouseId?: string,
    @Query('type') type?: TaskType,
    @Query('status', new ParseArrayPipe({ optional: true })) statuses?: TaskStatus[],
    @Query('priority', new ParseEnumPipe(TaskPriority, { optional: true })) priority?: TaskPriority,
    @Query('assignedTo', new ParseUUIDPipe({ optional: true })) assignedTo?: string,
    @Query('search') search?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<{ items: TaskResponseDto[]; nextCursor: string | null }> {
    return this.tasksService.listTasks(actorOf(user), {
      warehouseId,
      type,
      statuses: statuses?.filter(Boolean), // «status=» means any
      priority,
      assignedTo,
      search,
      cursor,
      limit: wholeLimit(limit),
    });
  }

  @Get('my')
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER)
  @ApiOperation({
    summary: 'Мои задачи — активные задачи, назначенные на текущего пользователя',
    description:
      'Страница новых задач этого пользователя. Одинаковое время создания не повторяется на следующей странице.',
  })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiOkResponse({ type: ListPageDto })
  getMyTasks(
    @CurrentUser() user: JwtPayload,
    @Query('search') search?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<{ items: TaskResponseDto[]; nextCursor: string | null }> {
    return this.tasksService.getMyTasks(actorOf(user), {
      search,
      cursor,
      limit: wholeLimit(limit),
    });
  }

  @Get('overdue')
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({
    summary: 'Список просроченных задач (срок выполнения истек, задача не завершена)',
  })
  @ApiQuery({ name: 'warehouseId', type: String, required: false })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiOkResponse({ type: ListPageDto })
  getOverdue(
    @CurrentUser() user: JwtPayload,
    @Query('warehouseId') warehouseId?: string,
    @Query('search') search?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<{ items: TaskResponseDto[]; nextCursor: string | null }> {
    return this.tasksService.getOverdueTasks(actorOf(user), warehouseId, {
      search,
      cursor,
      limit: wholeLimit(limit),
    });
  }

  @Get(':taskId')
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST, Role.WORKER)
  @ApiOperation({ summary: 'Получить данные одной задачи по ID' })
  @ApiParam({ name: 'taskId', type: String })
  @ApiOkResponse({ type: TaskResponseDto })
  getTask(
    @CurrentUser() user: JwtPayload,
    @Param('taskId', ParseUUIDPipe) taskId: string,
  ): Promise<TaskResponseDto> {
    return this.tasksService.getTask(actorOf(user), taskId);
  }

  // ── Create ────────────────────────────────────────────────────────────────────

  @Post()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Создать новую задачу' })
  @ApiCreatedResponse({ type: TaskResponseDto })
  createTask(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateTaskDto,
  ): Promise<TaskResponseDto> {
    // A scheme reaches the worker only after the server has calculated and checked it.
    if (dto.metadata?.loadingPlan) {
      throw AppException.unprocessable('Схему погрузки составляют в разделе «Погрузка машины»');
    }
    // Reports and slotting trust these fields, so only the server writes them.
    if (['source', 'slotting', 'savedTravelM'].some((key) => key in (dto.metadata ?? {}))) {
      throw AppException.unprocessable('Перемещения по рекомендациям создают в разделе размещения');
    }
    return this.tasksService.createTask(actorOf(user), dto);
  }

  // ── Assignment ────────────────────────────────────────────────────────────────

  @Patch(':taskId/assign')
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Назначить задачу на конкретного сотрудника' })
  @ApiParam({ name: 'taskId', type: String })
  @ApiOkResponse({ type: TaskResponseDto })
  assignTask(
    @CurrentUser() user: JwtPayload,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: AssignTaskDto,
  ): Promise<TaskResponseDto> {
    return this.tasksService.assignTask(actorOf(user), taskId, dto);
  }

  @Post('auto-assign')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER)
  @ApiOperation({
    summary: 'Авто-назначение следующей задачи',
    description:
      'Находит наиболее приоритетную задачу в статусе PENDING и назначает её на текущего пользователя.',
  })
  @ApiQuery({ name: 'warehouseId', type: String, required: true })
  @ApiQuery({ name: 'type', enum: TaskType, required: false })
  @ApiOkResponse({ type: TaskResponseDto })
  autoAssign(
    @CurrentUser() user: JwtPayload,
    @Query('warehouseId', ParseUUIDPipe) warehouseId: string,
    @Query('type') type?: TaskType,
  ): Promise<TaskResponseDto> {
    return this.tasksService.autoAssign(actorOf(user), warehouseId, type);
  }

  @Post(':taskId/claim')
  @WarehouseSelfScoped()
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER)
  @ApiOperation({
    summary: 'Забронировать задачу на себя',
    description:
      'Позволяет текущему пользователю забронировать конкретную задачу по UUID. ' +
      'Задача должна быть в статусе PENDING.',
  })
  @ApiParam({ name: 'taskId', type: String })
  @ApiOkResponse({ type: TaskResponseDto })
  claimTask(
    @CurrentUser() user: JwtPayload,
    @Param('taskId', ParseUUIDPipe) taskId: string,
  ): Promise<TaskResponseDto> {
    return this.tasksService.claimTask(actorOf(user), taskId);
  }

  // ── Lifecycle transitions ─────────────────────────────────────────────────────

  @Post(':taskId/start')
  @WarehouseSelfScoped()
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER)
  @ApiOperation({ summary: 'Взять задачу в работу: ASSIGNED → IN_PROGRESS' })
  @ApiParam({ name: 'taskId', type: String })
  @ApiOkResponse({ type: TaskResponseDto })
  startTask(
    @CurrentUser() user: JwtPayload,
    @Param('taskId', ParseUUIDPipe) taskId: string,
  ): Promise<TaskResponseDto> {
    return this.tasksService.startTask(actorOf(user), taskId);
  }

  @Post(':taskId/complete')
  @WarehouseSelfScoped()
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER)
  @ApiOperation({ summary: 'Завершить задачу: IN_PROGRESS → COMPLETED' })
  @ApiParam({ name: 'taskId', type: String })
  @ApiOkResponse({ type: TaskResponseDto })
  completeTask(
    @CurrentUser() user: JwtPayload,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: CompleteTaskDto,
  ): Promise<TaskResponseDto> {
    return this.tasksService.completeTask(actorOf(user), taskId, dto);
  }

  @Post(':taskId/fail')
  @WarehouseSelfScoped()
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER)
  @ApiOperation({ summary: 'Пометить задачу как проваленную: IN_PROGRESS → FAILED' })
  @ApiParam({ name: 'taskId', type: String })
  @ApiOkResponse({ type: TaskResponseDto })
  failTask(
    @CurrentUser() user: JwtPayload,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: CompleteTaskDto,
  ): Promise<TaskResponseDto> {
    return this.tasksService.failTask(actorOf(user), taskId, dto);
  }

  @Post(':taskId/cancel')
  @WarehouseSelfScoped()
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Отменить задачу (из любого нетерминального статуса)' })
  @ApiParam({ name: 'taskId', type: String })
  @ApiOkResponse({ type: TaskResponseDto })
  cancelTask(
    @CurrentUser() user: JwtPayload,
    @Param('taskId', ParseUUIDPipe) taskId: string,
  ): Promise<TaskResponseDto> {
    return this.tasksService.cancelTask(actorOf(user), taskId);
  }
}

function actorOf(user: JwtPayload): TaskActor {
  return {
    id: user.sub,
    tenantId: user.tenantId,
    role: user.role,
    readWarehouseIds: user.read_warehouses ?? null,
  };
}

function wholeLimit(limit?: string): number | undefined {
  if (limit === undefined) return undefined;
  const parsed = Number(limit);
  return Number.isInteger(parsed) ? parsed : undefined;
}
