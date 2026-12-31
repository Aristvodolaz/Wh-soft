import { Role } from '../types/role.enum';
import { canManageRole } from './role-policy';

const manager = { id: 'm1', role: Role.MANAGER };
const whAdmin = { id: 'w1', role: Role.WAREHOUSE_ADMIN };
const superAdmin = { id: 's1', role: Role.SUPER_ADMIN };

describe('canManageRole', () => {
  describe('MANAGER', () => {
    it.each([
      Role.SUPER_ADMIN,
      Role.WAREHOUSE_ADMIN,
      Role.MANAGER,
      Role.ANALYST,
      'PLATFORM_ADMIN',
      'PLATFORM_SUPER_ADMIN',
    ])('cannot create %s', (role) =>
      expect(canManageRole(manager, { role }, 'CREATE')).toBe(false),
    );
    it('creates a WORKER', () =>
      expect(canManageRole(manager, { role: Role.WORKER }, 'CREATE')).toBe(true));
    it.each([Role.MANAGER, Role.WAREHOUSE_ADMIN, Role.SUPER_ADMIN, Role.ANALYST])(
      'cannot promote a worker to %s',
      (to) =>
        expect(canManageRole(manager, { id: 'u', role: Role.WORKER }, 'CHANGE_ROLE', to)).toBe(
          false,
        ),
    );
    it('cannot change its own role', () =>
      expect(
        canManageRole(manager, { id: 'm1', role: Role.MANAGER }, 'CHANGE_ROLE', Role.WORKER),
      ).toBe(false));
    it.each([Role.MANAGER, Role.WAREHOUSE_ADMIN, Role.SUPER_ADMIN])(
      'cannot change the role of a %s',
      (role) =>
        expect(canManageRole(manager, { id: 'u', role }, 'CHANGE_ROLE', Role.WORKER)).toBe(false),
    );
    it.each([Role.MANAGER, Role.WAREHOUSE_ADMIN, Role.SUPER_ADMIN, Role.ANALYST])(
      'cannot deactivate a %s',
      (role) => expect(canManageRole(manager, { id: 'u', role }, 'DEACTIVATE')).toBe(false),
    );
    it.each([Role.MANAGER, Role.WAREHOUSE_ADMIN, Role.SUPER_ADMIN])(
      'cannot edit profile or PIN of a %s',
      (role) => expect(canManageRole(manager, { id: 'u', role }, 'EDIT')).toBe(false),
    );
    it('cannot deactivate itself', () =>
      expect(canManageRole(manager, { id: 'm1', role: Role.MANAGER }, 'DEACTIVATE')).toBe(false));
    it('manages a WORKER', () => {
      expect(canManageRole(manager, { id: 'u', role: Role.WORKER }, 'EDIT')).toBe(true);
      expect(canManageRole(manager, { id: 'u', role: Role.WORKER }, 'DEACTIVATE')).toBe(true);
      expect(
        canManageRole(manager, { id: 'u', role: Role.WORKER }, 'CHANGE_ROLE', Role.WORKER),
      ).toBe(true);
    });
  });

  describe('WAREHOUSE_ADMIN', () => {
    it.each([Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN])('cannot create %s', (role) =>
      expect(canManageRole(whAdmin, { role }, 'CREATE')).toBe(false),
    );
    it('cannot demote a peer', () =>
      expect(
        canManageRole(
          whAdmin,
          { id: 'w2', role: Role.WAREHOUSE_ADMIN },
          'CHANGE_ROLE',
          Role.WORKER,
        ),
      ).toBe(false));
    it('promotes a worker to MANAGER', () =>
      expect(
        canManageRole(whAdmin, { id: 'u', role: Role.WORKER }, 'CHANGE_ROLE', Role.MANAGER),
      ).toBe(true));
  });

  describe('SUPER_ADMIN', () => {
    it('manages every tenant role', () => {
      expect(canManageRole(superAdmin, { role: Role.SUPER_ADMIN }, 'CREATE')).toBe(true);
      expect(
        canManageRole(
          superAdmin,
          { id: 's2', role: Role.SUPER_ADMIN },
          'CHANGE_ROLE',
          Role.MANAGER,
        ),
      ).toBe(true);
    });
    it.each(['PLATFORM_ADMIN', 'PLATFORM_SUPER_ADMIN'])('cannot grant platform role %s', (to) => {
      expect(canManageRole(superAdmin, { role: to }, 'CREATE')).toBe(false);
      expect(canManageRole(superAdmin, { id: 'u', role: Role.WORKER }, 'CHANGE_ROLE', to)).toBe(
        false,
      );
    });
    it('cannot change its own role or deactivate itself', () => {
      expect(
        canManageRole(
          superAdmin,
          { id: 's1', role: Role.SUPER_ADMIN },
          'CHANGE_ROLE',
          Role.MANAGER,
        ),
      ).toBe(false);
      expect(canManageRole(superAdmin, { id: 's1', role: Role.SUPER_ADMIN }, 'DEACTIVATE')).toBe(
        false,
      );
    });
    it('denies CHANGE_ROLE without a new role', () =>
      expect(canManageRole(superAdmin, { id: 'u', role: Role.WORKER }, 'CHANGE_ROLE')).toBe(false));
  });

  it.each([Role.WORKER, Role.ANALYST, 'PLATFORM_ADMIN', ''])('%s manages nobody', (role) =>
    expect(canManageRole({ id: 'x', role }, { role: Role.WORKER }, 'CREATE')).toBe(false),
  );
});
