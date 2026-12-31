import { ForbiddenException } from '@nestjs/common';
import { MicroStockService } from './micro-stock.service';
import { OrganizationService } from './organization.service';

const KEY = '11111111-1111-4111-8111-111111111111';
const PRODUCT = '22222222-2222-4222-8222-222222222222';

function build(over: { assertCapability?: jest.Mock; provision?: jest.Mock; role?: string } = {}) {
  const query = jest.fn().mockResolvedValue([{ role: over.role ?? 'WAREHOUSE_ADMIN' }]);
  const dataSource = { query, transaction: jest.fn() };
  const organization = {
    assertCapability: over.assertCapability ?? jest.fn().mockResolvedValue(undefined),
    provisionDefaultStorage:
      over.provision ?? jest.fn().mockResolvedValue({ warehouseId: 'w', zoneId: 'z', cellId: 'c' }),
  };
  const service = new MicroStockService(
    dataSource as never,
    organization as unknown as OrganizationService,
    {} as never,
  );
  return { service, dataSource, organization };
}

describe('MicroStockService guards (no database)', () => {
  // R-03/V1: access follows the capability, not the profile name. A profile without RECEIVING is
  // refused by assertCapability (403) before default storage is provisioned or anything is written.
  it('refuses an organisation without the capability before any write or provisioning', async () => {
    const provision = jest.fn();
    const { service, dataSource } = build({
      assertCapability: jest
        .fn()
        .mockRejectedValue(new ForbiddenException('Capability RECEIVING is not available')),
      provision,
    });
    await expect(
      service.receive('t', 'u', { idempotencyKey: KEY, productId: PRODUCT, quantity: 1 }),
    ).rejects.toMatchObject({
      status: 403,
    });
    expect(provision).not.toHaveBeenCalled();
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('a non-MICRO profile with the capability gets default storage (no profile-name check)', async () => {
    const provision = jest.fn().mockResolvedValue({ warehouseId: 'w', zoneId: 'z', cellId: 'c' });
    const assertCapability = jest.fn().mockResolvedValue(undefined);
    const { service, dataSource } = build({ assertCapability, provision });
    dataSource.transaction.mockRejectedValue(new Error('stop after guard'));
    await expect(
      service.receive('t', 'u', { idempotencyKey: KEY, productId: PRODUCT, quantity: 1 }),
    ).rejects.toThrow('stop after guard');
    expect(assertCapability).toHaveBeenCalledWith('t', 'RECEIVING');
    expect(provision).toHaveBeenCalledWith('t');
  });

  it('refuses writes when the capability is gone (read-only subscription)', async () => {
    const { service, dataSource } = build({
      assertCapability: jest.fn().mockRejectedValue(new ForbiddenException('read only')),
    });
    await expect(
      service.issue('t', 'u', { idempotencyKey: KEY, productId: PRODUCT, quantity: 1 }),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(dataSource.transaction).not.toHaveBeenCalled();
  });

  it('a WORKER can receive but cannot issue (engine write-off permission)', async () => {
    const worker = build({ role: 'WORKER' });
    await expect(
      worker.service.issue('t', 'u', { idempotencyKey: KEY, productId: PRODUCT, quantity: 1 }),
    ).rejects.toMatchObject({ status: 403 });
    expect(worker.dataSource.transaction).not.toHaveBeenCalled();
  });

  it('reads need the INVENTORY_VIEW capability', async () => {
    const assertCapability = jest.fn().mockRejectedValue(new ForbiddenException('no'));
    const { service } = build({ assertCapability });
    await expect(service.summary('t')).rejects.toBeInstanceOf(ForbiddenException);
    expect(assertCapability).toHaveBeenCalledWith('t', 'INVENTORY_VIEW');
  });
});
