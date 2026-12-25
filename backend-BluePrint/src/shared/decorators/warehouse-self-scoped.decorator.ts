import { SetMetadata } from '@nestjs/common';

export const IS_WAREHOUSE_SELF_SCOPED_KEY = 'isWarehouseSelfScoped';

/**
 * Opens a route that names no warehouse or order to users with a warehouse allowlist; without it
 * UserAccessPolicyGuard refuses them. Use it only when the service filters by `read_warehouses`
 * itself, or when the data belongs to no warehouse (a catalogue without stock).
 */
export const WarehouseSelfScoped = () => SetMetadata(IS_WAREHOUSE_SELF_SCOPED_KEY, true);
