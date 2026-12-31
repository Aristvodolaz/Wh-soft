import 'reflect-metadata';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { RequestMethod, Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { IS_PERSONAL_MEMORY_ROUTE_KEY } from './decorators/personal-memory-route.decorator';
import { IS_PUBLIC_KEY } from './decorators/public.decorator';
import { IS_SAFE_READ_POST_KEY } from './decorators/safe-read-post.decorator';
import { IS_WAREHOUSE_SELF_SCOPED_KEY } from './decorators/warehouse-self-scoped.decorator';
import { declaresWarehouse, EXEMPT_PREFIXES, hasPrefix } from './guards/user-access-policy.guard';
import { ALLOW_WHEN_READ_ONLY_KEY } from './subscription/subscription.decorators';

/** Closed on purpose for a user with a warehouse allowlist: the action is not limited to their warehouses. */
const CLOSED: string[] = [
  'DELETE integration-keys/:id', // a key works for the whole organization
  'GET integration-keys',
  'GET integration-keys/log', // the journal covers the whole organization
  'POST integration-keys',
];

/** The service filters by read_warehouses, or the data belongs to no warehouse. Check that before adding a line. */
const SELF_SCOPED = [
  'DELETE optimization/vehicles/:vehicleId',
  'GET analytics/employees/:userId/kpi',
  'GET inventory/products',
  'GET inventory/products/:productId',
  'GET micro/analysis/abc-xyz',
  'GET micro/movements',
  'GET micro/products',
  'GET micro/products/:id',
  'GET micro/summary',
  'GET micro/zones',
  'GET micro/zones/:zoneId/cells',
  'GET optimization/vehicles',
  'GET orders',
  'GET organization/capabilities',
  'GET sync/pull',
  'GET tasks',
  'GET tasks/:taskId',
  'GET tasks/my',
  'GET tasks/overdue',
  'GET users',
  'GET warehouses',
  // Employees: the target needs a warehouse list inside the actor's list (employee-admin.ts, authorize).
  'PATCH employees/:id/profile',
  'PATCH employees/:id/role',
  'PATCH inventory/products/:productId',
  'PATCH tasks/:taskId/assign',
  'POST employees/:id/activate', // same check as PATCH employees
  'POST employees/:id/deactivate', // same check as PATCH employees
  'POST employees/:id/pin', // same check as PATCH employees
  'POST inventory/products',
  // Micro: stock lives in the default warehouse, a zone in its own one; both must be in the list.
  'POST micro/products', // without an opening balance: a catalogue entry, no warehouse to check
  'POST micro/products/:id/issue',
  'POST micro/products/:id/receive',
  'POST micro/zones',
  'POST micro/zones/:zoneId/racks',
  'POST optimization/loading/plan',
  'POST optimization/vehicles',
  'POST sync/push',
  'POST tasks/:taskId/cancel',
  'POST tasks/:taskId/claim',
  'POST tasks/:taskId/complete',
  'POST tasks/:taskId/fail',
  'POST tasks/:taskId/start',
  'POST warehouses', // the new warehouse is in nobody's list yet, and the reply shows only itself
  'PUT employees/:id/warehouse-access', // same check as PATCH employees
  'PUT optimization/vehicles/:vehicleId',
];

function controllers(dir: string): Type[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return controllers(path);
    // By content, not by file name: a controller may live in a module file.
    if (!entry.name.endsWith('.ts') || /\.spec\.ts$/.test(entry.name)) return [];
    if (!/^@Controller\(/m.test(readFileSync(path, 'utf8'))) return [];
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const found = Object.values(require(path) as Record<string, unknown>).filter(
      (value): value is Type =>
        typeof value === 'function' && Reflect.hasMetadata(PATH_METADATA, value),
    );
    if (!found.length)
      throw new Error(`${path}: export the controller, otherwise its routes are not checked`);
    return found;
  });
}

describe('warehouse scope of every route', () => {
  it('has a decision for each route that declares no warehouse or order', () => {
    const closed: string[] = [];
    const selfScoped: string[] = [];
    const readBlocked: string[] = []; // a read sent as POST must also work on a read-only subscription
    for (const controller of controllers(join(__dirname, '..'))) {
      const base = Reflect.getMetadata(PATH_METADATA, controller);
      if (hasPrefix(base, EXEMPT_PREFIXES)) continue;
      for (const name of Object.getOwnPropertyNames(controller.prototype)) {
        const handler = controller.prototype[name];
        const method =
          typeof handler === 'function' ? Reflect.getMetadata(METHOD_METADATA, handler) : undefined;
        if (typeof method !== 'number') continue;
        const has = (key: string) =>
          Reflect.getMetadata(key, handler) ?? Reflect.getMetadata(key, controller);
        const route =
          `${RequestMethod[method]} ${base}/${Reflect.getMetadata(PATH_METADATA, handler)}`.replace(
            /\/+$/,
            '',
          );
        if (has(IS_SAFE_READ_POST_KEY) && !has(ALLOW_WHEN_READ_ONLY_KEY)) readBlocked.push(route);
        if (has(IS_WAREHOUSE_SELF_SCOPED_KEY)) selfScoped.push(route);
        else if (
          !has(IS_PUBLIC_KEY) &&
          !has(IS_PERSONAL_MEMORY_ROUTE_KEY) &&
          !declaresWarehouse(controller, handler)
        ) {
          closed.push(route);
        }
      }
    }
    expect(readBlocked).toEqual([]);
    expect({ closed: closed.sort(), selfScoped: selfScoped.sort() }).toEqual({
      closed: CLOSED,
      selfScoped: SELF_SCOPED,
    });
  }, 60000);
});
