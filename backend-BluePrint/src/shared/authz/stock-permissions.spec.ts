import { Role } from '../types/role.enum';
import {
  hasStockPermission,
  stockPermissionForMovement,
  STOCK_PERMISSIONS,
} from './stock-permissions';

describe('stock permission map', () => {
  it('maps each movement type to one permission', () => {
    expect(stockPermissionForMovement('INBOUND')).toBe('stock.receive');
    expect(stockPermissionForMovement('RETURN')).toBe('stock.receive');
    expect(stockPermissionForMovement('TRANSFER')).toBe('stock.transfer');
    expect(stockPermissionForMovement('OUTBOUND')).toBe('stock.write_off');
    expect(stockPermissionForMovement('DAMAGED')).toBe('stock.write_off');
  });

  it('fails closed to write-off for unknown types', () => {
    expect(stockPermissionForMovement('SOMETHING_NEW')).toBe('stock.write_off');
  });

  it('lets a WORKER receive and transfer but never write off or adjust', () => {
    expect(hasStockPermission(Role.WORKER, 'stock.receive')).toBe(true);
    expect(hasStockPermission(Role.WORKER, 'stock.transfer')).toBe(true);
    expect(hasStockPermission(Role.WORKER, 'stock.write_off')).toBe(false);
    expect(hasStockPermission(Role.WORKER, 'stock.adjust')).toBe(false);
  });

  it('keeps write-off and adjust to SUPER_ADMIN, WAREHOUSE_ADMIN and MANAGER', () => {
    for (const permission of ['stock.write_off', 'stock.adjust'] as const) {
      expect([...STOCK_PERMISSIONS[permission]].sort()).toEqual(
        [Role.MANAGER, Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN].sort(),
      );
    }
  });

  it('denies ANALYST and unknown or missing roles everywhere', () => {
    for (const permission of Object.keys(STOCK_PERMISSIONS) as Array<
      keyof typeof STOCK_PERMISSIONS
    >) {
      expect(hasStockPermission(Role.ANALYST, permission)).toBe(false);
      expect(hasStockPermission('GUEST', permission)).toBe(false);
      expect(hasStockPermission(undefined, permission)).toBe(false);
    }
  });
});
