import { DataSource } from 'typeorm';
import { randomUUID } from 'crypto';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { CommandScopeService } from '../../../../shared/tenant/command-scope.service';
import { Role } from '../../../../shared/types/role.enum';
import { EventBusService } from '../../../../infrastructure/event-bus/event-bus.service';
import { InventoryItemRepository } from '../../infrastructure/repositories/inventory-item.repository';
import { InventoryMovementRepository } from '../../infrastructure/repositories/inventory-movement.repository';
import { ProductRepository } from '../../infrastructure/repositories/product.repository';
import { MoveInventoryDto } from '../dto/move-inventory.dto';
import { InventoryService } from './inventory.service';

/**
 * Operation permission is enforced in the service. The user's role is read from the
 * database, not from the request body, so a sync op from a WORKER is checked the same way.
 */
describe('InventoryService stock permissions', () => {
  const TENANT = randomUUID();
  const WORKER_ID = randomUUID();
  const ADMIN_ID = randomUUID();
  const roles: Record<string, string> = {
    [WORKER_ID]: Role.WORKER,
    [ADMIN_ID]: Role.WAREHOUSE_ADMIN,
  };

  let transaction: jest.Mock;
  let service: InventoryService;

  beforeEach(() => {
    transaction = jest.fn().mockRejectedValue(new Error('reached write path'));
    const dataSource = {
      query: jest.fn(async (_sql: string, params: unknown[]) => {
        const role = roles[params[0] as string];
        return role && params[1] === TENANT ? [{ role }] : [];
      }),
      transaction,
    };
    service = new InventoryService(
      {} as ProductRepository,
      {} as InventoryItemRepository,
      {} as InventoryMovementRepository,
      dataSource as unknown as DataSource,
      { publish: jest.fn() } as unknown as EventBusService,
      { assertCommand: jest.fn().mockResolvedValue(undefined) } as unknown as CommandScopeService,
    );
  });

  const moveDto = (type: string): MoveInventoryDto =>
    Object.assign(new MoveInventoryDto(), {
      inventoryItemId: randomUUID(),
      warehouseId: randomUUID(),
      fromCellId: randomUUID(),
      toCellId:
        type === 'TRANSFER' || type === 'INBOUND' || type === 'RETURN' ? randomUUID() : undefined,
      type,
      quantity: 1,
    });

  it.each(['OUTBOUND', 'DAMAGED'])(
    'denies a WORKER %s move before any stock write',
    async (type) => {
      await expect(service.move(TENANT, WORKER_ID, moveDto(type))).rejects.toMatchObject({
        status: 403,
      });
      expect(transaction).not.toHaveBeenCalled();
    },
  );

  it.each(['TRANSFER', 'INBOUND', 'RETURN'])(
    'lets a WORKER %s move reach the write path',
    async (type) => {
      await expect(service.move(TENANT, WORKER_ID, moveDto(type))).rejects.toThrow(
        'reached write path',
      );
      expect(transaction).toHaveBeenCalledTimes(1);
    },
  );

  it('lets a WAREHOUSE_ADMIN write off stock', async () => {
    await expect(service.move(TENANT, ADMIN_ID, moveDto('OUTBOUND'))).rejects.toThrow(
      'reached write path',
    );
    expect(transaction).toHaveBeenCalledTimes(1);
  });

  it('denies a user the tenant does not own, even with a valid role elsewhere', async () => {
    await expect(service.move(randomUUID(), ADMIN_ID, moveDto('TRANSFER'))).rejects.toBeInstanceOf(
      AppException,
    );
    expect(transaction).not.toHaveBeenCalled();
  });

  it('denies a WORKER adjustment before reading the item', async () => {
    await expect(
      service.adjust(TENANT, WORKER_ID, {
        inventoryItemId: randomUUID(),
        warehouseId: randomUUID(),
        expectedQuantity: 5,
        actualQuantity: 0,
        reason: 'count',
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(transaction).not.toHaveBeenCalled();
  });
});
