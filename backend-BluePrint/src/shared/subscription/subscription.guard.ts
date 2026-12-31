import { CanActivate, ExecutionContext, HttpStatus, Injectable } from '@nestjs/common';
import { PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import { AppException } from '../exceptions/app.exception';
import {
  clientAccess,
  effectiveSubscriptionStatus,
  SubscriptionStatus,
} from '../../modules/organization/domain/subscription-state';
import { allowedModules, PlanModule } from '../../modules/organization/domain/plan';
import type { AccessRequest } from '../../modules/auth/application/strategies/jwt.strategy';
import {
  ALLOW_WHEN_READ_ONLY_KEY,
  PLAN_MODULE_KEY,
  SKIP_SUBSCRIPTION_KEY,
} from './subscription.decorators';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Controllers outside client business access. /auth/* (login, refresh, logout, invitations/accept)
 * must work in every state so a user can sign out or accept an invitation; /platform/* has its own
 * PlatformAdminGuard; health and metrics are probes. Matched on controller path metadata, so the
 * global prefix and URI version do not matter.
 */
const EXEMPT_CONTROLLER_PATHS = ['auth', 'platform', 'health', 'metrics'];

export function isExemptControllerPath(path: unknown): boolean {
  const paths = Array.isArray(path) ? path : [path];
  return paths.some(
    (p) =>
      typeof p === 'string' &&
      EXEMPT_CONTROLLER_PATHS.some((e) => {
        const clean = p.replace(/^\/+/, '');
        return clean === e || clean.startsWith(`${e}/`);
      }),
  );
}

const NO_ACCESS_CODE: Partial<Record<SubscriptionStatus, string>> = {
  [SubscriptionStatus.PENDING]: 'SUBSCRIPTION_PENDING',
  [SubscriptionStatus.SUSPENDED]: 'SUBSCRIPTION_SUSPENDED',
};

/**
 * Global guard, registered after JwtAuthGuard. Reads the organisation state from the database on
 * every request (never from token claims), so an access token issued before a status change is
 * judged by the current status.
 * - TRIAL, ACTIVE: everything.
 * - READ_ONLY, EXPIRED: GET/HEAD/OPTIONS and @AllowWhenReadOnly only; other methods 403
 *   SUBSCRIPTION_READ_ONLY. This covers POST /sync/push (refused) and GET /sync/pull (allowed).
 * - PENDING, SUSPENDED, CANCELLED, ARCHIVED, unknown: 403 on every client route, reads included.
 * WebSocket and other non-HTTP contexts are not handled here (see the gateway).
 */
@Injectable()
export class SubscriptionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly dataSource: DataSource,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const flag = (key: string) =>
      this.reflector.getAllAndOverride<boolean>(key, [context.getHandler(), context.getClass()]);
    if (flag(IS_PUBLIC_KEY) || flag(SKIP_SUBSCRIPTION_KEY)) return true;
    if (isExemptControllerPath(Reflect.getMetadata(PATH_METADATA, context.getClass()))) return true;

    const req = context
      .switchToHttp()
      .getRequest<{ method: string; user?: { tenantId?: string } } & AccessRequest>();
    const tenantId = req.user?.tenantId;
    // JwtAuthGuard runs first; a protected route without a tenant is a wiring error. Fail closed.
    if (!tenantId) throw subscriptionDenied('SUBSCRIPTION_INACTIVE', null);

    // JwtStrategy has just read this row for this very request.
    const row: AccessRequest['tenantAccess'] =
      req.tenantAccess ??
      (
        await this.dataSource.query(
          `SELECT subscription_status, trial_ends_at, license_ends_at, is_active, activated_at, plan_modules FROM tenants WHERE id = $1`,
          [tenantId],
        )
      )[0];
    if (!row) throw subscriptionDenied('SUBSCRIPTION_INACTIVE', null);

    const status = effectiveSubscriptionStatus({
      subscriptionStatus: row.subscription_status,
      trialEndsAt: row.trial_ends_at,
      licenseEndsAt: row.license_ends_at,
      isActive: row.is_active,
      activatedAt: row.activated_at,
    });
    const access = clientAccess(status);
    const module = this.reflector.getAllAndOverride<PlanModule>(PLAN_MODULE_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (module && access !== 'NONE' && !allowedModules(row.plan_modules, status).includes(module)) {
      throw new AppException(
        'PLAN_MODULE_REQUIRED',
        'Этот модуль не входит в тариф организации.',
        HttpStatus.FORBIDDEN,
        { module },
      );
    }
    if (access === 'WRITE') return true;
    if (access === 'READ') {
      if (SAFE_METHODS.has(req.method.toUpperCase()) || flag(ALLOW_WHEN_READ_ONLY_KEY)) return true;
      throw subscriptionDenied('SUBSCRIPTION_READ_ONLY', status);
    }
    throw subscriptionDenied(NO_ACCESS_CODE[status] ?? 'SUBSCRIPTION_INACTIVE', status);
  }
}

function subscriptionDenied(code: string, status: SubscriptionStatus | null): AppException {
  const message =
    code === 'SUBSCRIPTION_READ_ONLY'
      ? 'The organisation subscription is read-only. Changes are not allowed.'
      : 'Client access for this organisation is not available.';
  return new AppException(code, message, HttpStatus.FORBIDDEN, { subscriptionStatus: status });
}
