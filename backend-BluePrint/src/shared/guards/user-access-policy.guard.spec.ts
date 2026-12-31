import {
  Controller,
  ExecutionContext,
  Get,
  ParseUUIDPipe,
  Post,
  Body,
  Query,
} from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { IsOptional, IsUUID } from 'class-validator';
import { DataSource } from 'typeorm';
import { PersonalMemoryRoute } from '../decorators/personal-memory-route.decorator';
import { WarehouseSelfScoped } from '../decorators/warehouse-self-scoped.decorator';
import { UserAccessPolicyGuard } from './user-access-policy.guard';

const WH_A = '11111111-1111-4111-8111-111111111111';
const WH_B = '22222222-2222-4222-8222-222222222222';

class RequiredDto {
  @IsUUID() warehouseId: string;
}
class OptionalDto {
  @IsOptional() @IsUUID() warehouseId?: string;
}

@Controller('routes')
class Routes {
  @Get('stock') undeclared() {}
  @Get('list') @WarehouseSelfScoped() selfScoped() {}
  @Get('notes') @PersonalMemoryRoute() memory() {}
  @Get(':warehouseId/cells') path() {}
  @Get('q') query(@Query('warehouseId', ParseUUIDPipe) _id: string) {}
  @Get('qo') optionalQuery(
    @Query('warehouseId', new ParseUUIDPipe({ optional: true })) _id?: string,
  ) {}
  @Post('b') body(@Body() _dto: RequiredDto) {}
  @Post('bo') optionalBody(@Body() _dto: OptionalDto) {}
}

function ctx(method: string, req: Record<string, unknown>, path = 'x'): ExecutionContext {
  class Ctl {
    @WarehouseSelfScoped()
    handler() {}
  }
  Reflect.defineMetadata(PATH_METADATA, path, Ctl);
  return {
    getType: () => 'http',
    getHandler: () => Ctl.prototype.handler,
    getClass: () => Ctl,
    switchToHttp: () => ({ getRequest: () => ({ method, ...req }) }),
  } as unknown as ExecutionContext;
}

/** `foreignOrders`: ids the database reports as stored in a warehouse outside the allowlist. */
function guard(foreignOrders: string[] = []): UserAccessPolicyGuard {
  const query = async (_sql: string, [, ids]: [string, string[]]) =>
    ids.filter((id) => foreignOrders.includes(id));
  return new UserAccessPolicyGuard(new Reflector(), { query } as unknown as DataSource);
}

const user = (read_warehouses: string[] | null, can_write = true) =>
  ({ sub: 'u', tenantId: 't', role: 'WORKER', read_warehouses, can_write }) as never;

describe('UserAccessPolicyGuard', () => {
  const denied = (method: string, req: Record<string, unknown>, path?: string, orders?: string[]) =>
    expect(guard(orders).canActivate(ctx(method, req, path))).rejects.toMatchObject({
      status: 403,
    });
  const passes = (method: string, req: Record<string, unknown>, path?: string, orders?: string[]) =>
    expect(guard(orders).canActivate(ctx(method, req, path))).resolves.toBe(true);

  it('allows a warehouse the user can read', async () => {
    await passes('GET', { user: user([WH_A]), query: { warehouseId: WH_A } });
  });

  it('denies when params and query disagree, whichever one is allowed', async () => {
    await denied('GET', {
      user: user([WH_A]),
      params: { warehouseId: WH_A },
      query: { warehouseId: WH_B },
    });
    await denied('POST', {
      user: user([WH_A]),
      query: { warehouseId: WH_A },
      body: { warehouseId: WH_B },
    });
  });

  it('denies every method when the allowlist is empty', async () => {
    await denied('GET', { user: user([]) });
    await denied('POST', { user: user([]) });
  });

  it('keeps read-only users off mutating verbs', async () => {
    await denied('POST', { user: user([WH_A], false) });
  });

  it.each([
    ['snake_case query', { query: { warehouse_id: WH_B } }],
    ['prefixed name', { body: { warehouseId: WH_A, toWarehouseId: WH_B } }],
    [
      'nested object',
      { body: { warehouseId: WH_A, assumptions: { transfer: { toWarehouseId: WH_B } } } },
    ],
    ['array of ids', { body: { warehouseIds: [WH_A, WH_B] } }],
    ['array body', { body: [{ warehouseId: WH_A }, { warehouseId: WH_B }] }],
    ['repeated query key', { query: { warehouseId: [WH_A, WH_B] } }],
  ])('denies a foreign warehouse passed as %s', async (_name, req) => {
    await denied('POST', { user: user([WH_A]), ...req });
    await passes('POST', { user: user(null), ...req });
  });

  it('treats an order id as its warehouse', async () => {
    const order = '33333333-3333-4333-8333-333333333333';
    await denied('GET', { user: user([WH_A]), params: { orderId: order } }, 'orders', [order]);
    await denied(
      'POST',
      { user: user([WH_A]), body: { orders: [{ orderId: order, stop: 1 }] } },
      'optimization',
      [order],
    );
    await passes('GET', { user: user([WH_A]), params: { orderId: order } }, 'orders');
    await passes('GET', { user: user(null), params: { orderId: order } }, 'orders', [order]);
    await passes('GET', { user: user([WH_A]), params: { orderId: 'not-a-uuid' } }, 'orders');
  });

  it.each([
    ['undeclared', false],
    ['optionalQuery', false],
    ['optionalBody', false],
    ['selfScoped', true],
    ['memory', true],
    ['path', true],
    ['query', true],
    ['body', true],
  ] as const)(
    'route %s without a decorator decision: open to a restricted user = %s',
    async (name, open) => {
      const run = (read: string[] | null) =>
        guard().canActivate({
          getType: () => 'http',
          getHandler: () => Routes.prototype[name],
          getClass: () => Routes,
          // An allowed warehouse id that the route never reads must not open it.
          switchToHttp: () => ({
            getRequest: () => ({ method: 'GET', user: user(read), query: { warehouseId: WH_A } }),
          }),
        } as unknown as ExecutionContext);
      if (open) await expect(run([WH_A])).resolves.toBe(true);
      else await expect(run([WH_A])).rejects.toMatchObject({ status: 403 });
      await expect(run(null)).resolves.toBe(true);
    },
  );

  it('leaves sync bodies to the per-operation check', async () => {
    const body = { operations: [{ payload: { warehouseId: WH_B } }] };
    await passes('POST', { user: user([WH_A]), body }, 'sync');
    await denied('GET', { user: user([WH_A]), query: { warehouseId: WH_B } }, 'sync');
  });
});
