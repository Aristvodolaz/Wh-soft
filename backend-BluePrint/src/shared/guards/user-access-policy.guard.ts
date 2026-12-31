import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  ParseUUIDPipe,
  Type,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PATH_METADATA, ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { getMetadataStorage } from 'class-validator';
import { DataSource } from 'typeorm';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { IS_PERSONAL_MEMORY_ROUTE_KEY } from '../decorators/personal-memory-route.decorator';
import { IS_SAFE_READ_POST_KEY } from '../decorators/safe-read-post.decorator';
import { IS_WAREHOUSE_SELF_SCOPED_KEY } from '../decorators/warehouse-self-scoped.decorator';
import { JwtPayload } from '../decorators/current-user.decorator';
import { AppException } from '../exceptions/app.exception';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const EXEMPT_PREFIXES = ['auth', 'platform', 'health', 'metrics'];
/** Sync checks every operation itself: one refused operation must not block the terminal's whole queue. */
const SELF_CHECKED_BODY_PREFIXES = ['sync'];
const WAREHOUSE_KEY = /warehouse_?ids?$/i;
const ORDER_KEY = /order_?ids?$/i;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function hasPrefix(
  controllerPath: string | string[] | undefined,
  prefixes: string[],
): boolean {
  if (!controllerPath) return false;
  const paths = Array.isArray(controllerPath) ? controllerPath : [controllerPath];
  return paths.some((p) => {
    const clean = p.replace(/^\/+/, '').toLowerCase();
    return prefixes.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`));
  });
}

/**
 * True when the route itself cannot run without a warehouse or an order: a path parameter, a query
 * value behind ParseUUIDPipe, or a required DTO field. The request alone proves nothing, because a
 * caller can add an unused `?warehouseId=` to any route.
 */
export function declaresWarehouse(controller: Type, handler: { name: string }): boolean {
  if (/:(warehouseId|orderId)\b/.test(String(Reflect.getMetadata(PATH_METADATA, handler) ?? '')))
    return true;
  const args: Record<string, { index: number; data?: unknown; pipes?: unknown[] }> =
    Reflect.getMetadata(ROUTE_ARGS_METADATA, controller, handler.name) ?? {};
  const types: unknown[] =
    Reflect.getMetadata('design:paramtypes', controller.prototype, handler.name) ?? [];
  return Object.values(args).some(({ index, data, pipes }) => {
    if (typeof data === 'string') return data === 'warehouseId' && !!pipes?.includes(ParseUUIDPipe);
    const type = types[index];
    if (typeof type !== 'function') return false;
    const rules = getMetadataStorage()
      .getTargetValidationMetadatas(type, '', false, false)
      .filter((rule) => rule.propertyName === 'warehouseId');
    return rules.length > 0 && !rules.some((rule) => rule.type === 'conditionalValidation');
  });
}

/** Values of every matching key at any depth, so `toWarehouseId` or a nested object cannot slip past. */
function collect(root: unknown, key: RegExp): string[] {
  const found: string[] = [];
  const stack: unknown[] = [root];
  while (stack.length) {
    const node = stack.pop();
    if (node === null || typeof node !== 'object') continue;
    for (const [name, value] of Object.entries(node)) {
      stack.push(value);
      if (!key.test(name)) continue;
      for (const v of Array.isArray(value) ? value : [value]) {
        if (v !== undefined && v !== null && String(v).trim() !== '') found.push(String(v).trim());
      }
    }
  }
  return found;
}

/**
 * Enforces live server-side per-user `canWrite` and `readWarehouseIds` loaded by JwtStrategy.
 * - `canWrite === false`: blocks mutating HTTP verbs (403 USER_READ_ONLY).
 * - `two_factor_missing`: a privileged user may only reach auth/* until the second factor is on.
 * - `readWarehouseIds !== null`: enforces explicit warehouse allowlist; empty `[]` denies all.
 *   An order id counts as its warehouse, because order routes carry no warehouse id.
 *   A route that declares neither is refused unless it is marked @WarehouseSelfScoped().
 */
@Injectable()
export class UserAccessPolicyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly dataSource: DataSource,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;
    const controllerPath = Reflect.getMetadata(PATH_METADATA, context.getClass());
    const req = context.switchToHttp().getRequest<{
      method: string;
      user?: JwtPayload;
      params?: Record<string, unknown>;
      query?: Record<string, unknown>;
      body?: Record<string, unknown>;
    }>();
    const user = req.user;
    if (user?.two_factor_missing && !hasPrefix(controllerPath, ['auth'])) {
      throw new AppException(
        'TWO_FACTOR_SETUP_REQUIRED',
        'Включите двухфакторный вход: без него работа администратора закрыта.',
        HttpStatus.FORBIDDEN,
      );
    }
    if (!user || hasPrefix(controllerPath, EXEMPT_PREFIXES)) return true;

    const isPersonalMemory = this.reflector.getAllAndOverride<boolean>(
      IS_PERSONAL_MEMORY_ROUTE_KEY,
      [context.getHandler(), context.getClass()],
    );
    const isSafeReadPost = this.reflector.getAllAndOverride<boolean>(IS_SAFE_READ_POST_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (
      user.can_write === false &&
      !SAFE_METHODS.has(req.method.toUpperCase()) &&
      !isPersonalMemory &&
      !isSafeReadPost
    ) {
      throw new AppException(
        'USER_READ_ONLY',
        'Операции изменения данных запрещены для данной учётной записи.',
        HttpStatus.FORBIDDEN,
      );
    }

    if (Array.isArray(user.read_warehouses)) {
      const allowed = new Set(user.read_warehouses.map((w) => String(w)));
      // Every location is checked: a value in params must not hide a different one in query or body.
      const sources = [
        req.params,
        req.query,
        hasPrefix(controllerPath, SELF_CHECKED_BODY_PREFIXES) ? undefined : req.body,
      ];
      const requested = collect(sources, WAREHOUSE_KEY);
      if (requested.some((id) => !allowed.has(id))) {
        throw new AppException(
          'WAREHOUSE_ACCESS_DENIED',
          'У вас нет прав доступа к указанному складу.',
          HttpStatus.FORBIDDEN,
        );
      }
      // An empty allowlist denies everything, including reads (as the class comment states).
      if (allowed.size === 0 && !isPersonalMemory) {
        throw new AppException(
          'WAREHOUSE_ACCESS_DENIED',
          'У вас нет прав доступа ни к одному складу.',
          HttpStatus.FORBIDDEN,
        );
      }
      const isSelfScoped = this.reflector.getAllAndOverride<boolean>(IS_WAREHOUSE_SELF_SCOPED_KEY, [
        context.getHandler(),
        context.getClass(),
      ]);
      if (
        !isSelfScoped &&
        !isPersonalMemory &&
        !declaresWarehouse(context.getClass(), context.getHandler())
      ) {
        throw new AppException(
          'WAREHOUSE_ACCESS_DENIED',
          'Раздел недоступен: он показывает данные всех складов, а ваш доступ ограничен списком складов.',
          HttpStatus.FORBIDDEN,
        );
      }
      const orderIds = collect(sources, ORDER_KEY).filter((id) => UUID.test(id));
      if (orderIds.length && (await this.anyOrderOutside(user.tenantId, orderIds, [...allowed]))) {
        throw new AppException(
          'WAREHOUSE_ACCESS_DENIED',
          'У вас нет прав доступа к складу этого заказа.',
          HttpStatus.FORBIDDEN,
        );
      }
    }

    return true;
  }

  private async anyOrderOutside(
    tenantId: string,
    orderIds: string[],
    allowed: string[],
  ): Promise<boolean> {
    const rows: unknown[] = await this.dataSource.query(
      `SELECT 1 FROM orders
       WHERE tenant_id = $1 AND id = ANY($2::uuid[]) AND NOT (warehouse_id = ANY($3::uuid[]))
       LIMIT 1`,
      [tenantId, orderIds, allowed],
    );
    return rows.length > 0;
  }
}
