import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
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
  ApiNoContentResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import { Roles } from '../../../../shared/decorators/roles.decorator';
import { WarehouseSelfScoped } from '../../../../shared/decorators/warehouse-self-scoped.decorator';
import { RolesGuard } from '../../../../shared/guards/roles.guard';
import { Role } from '../../../../shared/types/role.enum';
import { OrderStatus, OrderType } from '../../domain/entities/order.entity';
import { OrdersService } from '../../application/services/orders.service';
import { AddOrderItemDto } from '../../application/dto/add-order-item.dto';
import { ShipOrderDto } from '../../application/dto/ship-order.dto';
import {
  PickLineDto,
  PlaceReceiptDto,
  ReceiveLineDto,
} from '../../application/dto/order-command.dto';
import { CreateOrderDto } from '../../application/dto/create-order.dto';
import { PickErrorsDto, RegisterPickErrorDto } from '../../application/dto/pick-error.dto';
import { UpdateOrderDto } from '../../application/dto/update-order.dto';
import {
  OrderItemResponseDto,
  OrderReceiptDto,
  OrderResponseDto,
} from '../../application/dto/order-response.dto';
import { ListPageDto } from '../../../../shared/dto/list-page.dto';

@ApiTags('orders')
@ApiBearerAuth()
@UseGuards(AuthGuard('jwt'), RolesGuard)
@Controller('orders')
export class OrdersController {
  constructor(private readonly ordersService: OrdersService) {}

  // ── List / Get ───────────────────────────────────────────────────────────────

  @Get()
  @WarehouseSelfScoped()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'Получить список всех заказов организации' })
  @ApiQuery({ name: 'warehouseId', type: String, required: false })
  @ApiQuery({ name: 'type', enum: OrderType, required: false })
  @ApiQuery({ name: 'status', enum: OrderStatus, required: false })
  @ApiQuery({ name: 'search', required: false })
  @ApiQuery({ name: 'start', required: false })
  @ApiQuery({ name: 'end_exclusive', required: false })
  @ApiQuery({ name: 'timezone', required: false })
  @ApiQuery({ name: 'cursor', required: false })
  @ApiQuery({ name: 'limit', required: false })
  @ApiOkResponse({ type: ListPageDto })
  listOrders(
    @CurrentUser() user: JwtPayload,
    @Query('warehouseId', new ParseUUIDPipe({ optional: true })) warehouseId?: string,
    @Query('type') type?: OrderType,
    @Query('status') status?: OrderStatus,
    @Query('search') search?: string,
    @Query('start') start?: string,
    @Query('end_exclusive') endExclusive?: string,
    @Query('timezone') timezone?: string,
    @Query('cursor') cursor?: string,
    @Query('limit') limit?: string,
  ): Promise<{ items: OrderResponseDto[]; nextCursor: string | null }> {
    const parsed = limit === undefined ? undefined : Number(limit);
    return this.ordersService.listOrders(user.tenantId, {
      warehouseId,
      allowedWarehouseIds: Array.isArray(user.read_warehouses) ? user.read_warehouses : null,
      type,
      status,
      search,
      start,
      endExclusive,
      timezone,
      cursor,
      limit: Number.isInteger(parsed) ? parsed : undefined,
    });
  }

  @Get(':orderId')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST, Role.WORKER)
  @ApiOperation({ summary: 'Получить данные одного заказа по ID (включая позиции)' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiOkResponse({ type: OrderResponseDto })
  getOrder(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderResponseDto> {
    return this.ordersService.getOrder(user.tenantId, orderId);
  }

  @Get(':orderId/receipts')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'История приёмки поставки: партии, недостачи, излишки, отказы' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiOkResponse({ type: [OrderReceiptDto] })
  listReceipts(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderReceiptDto[]> {
    return this.ordersService.listReceipts(user.tenantId, orderId);
  }

  @Get(':orderId/pick-errors')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.ANALYST)
  @ApiOperation({ summary: 'Отборы заказа и найденные в них ошибки комплектации' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiOkResponse({ type: PickErrorsDto })
  listPickErrors(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<PickErrorsDto> {
    return this.ordersService.listPickErrors(user.tenantId, orderId);
  }

  @Post(':orderId/pick-errors')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Зарегистрировать ошибку комплектации. Остатки не меняются' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiCreatedResponse({ type: PickErrorsDto })
  registerPickError(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: RegisterPickErrorDto,
  ): Promise<PickErrorsDto> {
    return this.ordersService.registerPickError(user.tenantId, orderId, body, user.sub);
  }

  // ── Create / Update ──────────────────────────────────────────────────────────

  @Post()
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Создать новый заказ' })
  @ApiCreatedResponse({ type: OrderResponseDto })
  createOrder(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateOrderDto,
  ): Promise<OrderResponseDto> {
    return this.ordersService.createOrder(user.tenantId, user.sub, dto);
  }

  @Patch(':orderId')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Обновить заголовки заказа (только в статусе DRAFT)' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiOkResponse({ type: OrderResponseDto })
  updateOrder(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: UpdateOrderDto,
  ): Promise<OrderResponseDto> {
    return this.ordersService.updateOrder(user.tenantId, orderId, dto);
  }

  // ── Order Items ──────────────────────────────────────────────────────────────

  @Post(':orderId/items')
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Добавить позицию в черновик заказа (DRAFT)' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiCreatedResponse({ type: OrderItemResponseDto })
  addItem(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: AddOrderItemDto,
  ): Promise<OrderItemResponseDto> {
    return this.ordersService.addItem(user.tenantId, orderId, dto);
  }

  @Delete(':orderId/items/:itemId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Удалить позицию из черновика заказа (DRAFT)' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiParam({ name: 'itemId', type: String })
  @ApiNoContentResponse()
  removeItem(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
  ): Promise<void> {
    return this.ordersService.removeItem(user.tenantId, orderId, itemId);
  }

  // ── Status Transitions ───────────────────────────────────────────────────────

  @Post(':orderId/confirm')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Подтвердить заказ: DRAFT → CONFIRMED' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiOkResponse({ type: OrderResponseDto })
  confirm(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderResponseDto> {
    return this.ordersService.transitionStatus(
      user.tenantId,
      orderId,
      OrderStatus.CONFIRMED,
      user.sub,
    );
  }

  @Post(':orderId/items/:itemId/receive')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Принять фактическое количество по строке поставки' })
  receive(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() body: ReceiveLineDto,
  ) {
    return this.ordersService.receiveLine(user.tenantId, orderId, itemId, {
      ...body,
      performedBy: user.sub,
    });
  }

  @Post(':orderId/items/:itemId/place')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Разместить принятый остаток в ячейку' })
  place(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: PlaceReceiptDto,
  ) {
    return this.ordersService.placeReceipt(
      user.tenantId,
      body.warehouseId,
      body.inventoryItemId,
      body.cellId,
      user.sub,
    );
  }

  @Post(':orderId/start-picking')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER)
  @ApiOperation({ summary: 'Начать сборку: CONFIRMED → IN_PICKING' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiOkResponse({ type: OrderResponseDto })
  startPicking(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderResponseDto> {
    return this.ordersService.transitionStatus(
      user.tenantId,
      orderId,
      OrderStatus.IN_PICKING,
      user.sub,
    );
  }

  @Post(':orderId/picks')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER)
  @ApiOperation({ summary: 'Сохранить отбор строки по штрихкоду, партии и ячейке' })
  pick(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: PickLineDto,
  ) {
    return this.ordersService.pickLine(user.tenantId, orderId, { ...body, performedBy: user.sub });
  }

  @Post(':orderId/mark-picked')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER)
  @ApiOperation({ summary: 'Завершить сборку: IN_PICKING → PICKED' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiOkResponse({ type: OrderResponseDto })
  markPicked(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderResponseDto> {
    return this.ordersService.transitionStatus(
      user.tenantId,
      orderId,
      OrderStatus.PICKED,
      user.sub,
    );
  }

  @Post(':orderId/start-packing')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER)
  @ApiOperation({ summary: 'Начать упаковку: PICKED → IN_PACKING' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiOkResponse({ type: OrderResponseDto })
  startPacking(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderResponseDto> {
    return this.ordersService.transitionStatus(
      user.tenantId,
      orderId,
      OrderStatus.IN_PACKING,
      user.sub,
    );
  }

  @Post(':orderId/mark-packed')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER, Role.WORKER)
  @ApiOperation({ summary: 'Завершить упаковку: IN_PACKING → PACKED' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiOkResponse({ type: OrderResponseDto })
  markPacked(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderResponseDto> {
    return this.ordersService.transitionStatus(
      user.tenantId,
      orderId,
      OrderStatus.PACKED,
      user.sub,
    );
  }

  @Post(':orderId/ship')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Отгрузить заказ: PACKED → SHIPPED' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiOkResponse({ type: OrderResponseDto })
  ship(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() body: ShipOrderDto,
  ) {
    if (body?.commandId) {
      return this.ordersService.shipOrder(user.tenantId, orderId, {
        commandId: body.commandId,
        allowPartial: body.allowPartial === true,
        performedBy: user.sub,
        quantity: body.quantity,
      });
    }
    return this.ordersService.transitionStatus(
      user.tenantId,
      orderId,
      OrderStatus.SHIPPED,
      user.sub,
    );
  }

  @Post(':orderId/deliver')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({ summary: 'Пометить как доставленный: SHIPPED → DELIVERED' })
  @ApiParam({ name: 'orderId', type: String })
  @ApiOkResponse({ type: OrderResponseDto })
  deliver(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderResponseDto> {
    return this.ordersService.transitionStatus(
      user.tenantId,
      orderId,
      OrderStatus.DELIVERED,
      user.sub,
    );
  }

  @Post(':orderId/close-remainder')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({
    summary: 'Закрыть остаток частично принятой поставки или частично отгруженного заказа',
    description: 'Поставка становится завершённой (DELIVERED), заказ — отгруженным (SHIPPED).',
  })
  @ApiParam({ name: 'orderId', type: String })
  @ApiOkResponse({ type: OrderResponseDto })
  closeRemainder(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderResponseDto> {
    return this.ordersService.closeRemainder(user.tenantId, orderId, user.sub);
  }

  @Post(':orderId/cancel')
  @HttpCode(HttpStatus.OK)
  @Roles(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN, Role.MANAGER)
  @ApiOperation({
    summary: 'Отменить заказ',
    description:
      'Разрешено от DRAFT до PACKED, пока по заказу ничего не принято и не отгружено. Иначе — закрыть остаток.',
  })
  @ApiParam({ name: 'orderId', type: String })
  @ApiOkResponse({ type: OrderResponseDto })
  cancel(
    @CurrentUser() user: JwtPayload,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ): Promise<OrderResponseDto> {
    return this.ordersService.transitionStatus(
      user.tenantId,
      orderId,
      OrderStatus.CANCELLED,
      user.sub,
    );
  }
}
