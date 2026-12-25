import { GUARDS_METADATA } from '@nestjs/common/constants';
import { ROLES_KEY } from '../../../shared/decorators/roles.decorator';
import { RolesGuard } from '../../../shared/guards/roles.guard';
import { Role } from '../../../shared/types/role.enum';
import { OrganizationController } from './organization.controller';

describe('OrganizationController', () => {
  const view = { operationalProfile: 'MICRO', capabilities: [] };
  const service = { getCapabilities: jest.fn().mockResolvedValue(view) };
  const controller = new OrganizationController(service as never);

  beforeEach(() => service.getCapabilities.mockClear());

  it('GET capabilities passes the token tenant (via @TenantId) to the service and returns its view', async () => {
    const result = await controller.getCapabilities('tenant-from-token');
    expect(service.getCapabilities).toHaveBeenCalledWith('tenant-from-token');
    expect(result).toBe(view);
  });

  it('takes no tenant from the request: the only parameter is the token tenant', () => {
    expect(controller.getCapabilities.length).toBe(1);
  });

  it('is protected by the JWT strategy guard and the roles guard', () => {
    const guards: unknown[] = Reflect.getMetadata(GUARDS_METADATA, OrganizationController);
    expect(guards).toHaveLength(2);
    expect(guards[1]).toBe(RolesGuard);
    expect(typeof guards[0]).toBe('function');
  });

  it('declares the roles allowed to read capabilities', () => {
    const roles = Reflect.getMetadata(ROLES_KEY, controller.getCapabilities);
    expect(roles).toEqual(
      expect.arrayContaining([
        Role.SUPER_ADMIN,
        Role.WAREHOUSE_ADMIN,
        Role.MANAGER,
        Role.WORKER,
        Role.ANALYST,
      ]),
    );
  });
});
