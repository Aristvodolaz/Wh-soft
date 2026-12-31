import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import type { Response } from 'express';
import { bindTenant } from '../../shared/database/tenant-context';
import { AppException } from '../../shared/exceptions/app.exception';
import {
  clientAccess,
  effectiveSubscriptionStatus,
} from '../organization/domain/subscription-state';
import { IntegrationLogService, LoggedRequest } from './integration-log.service';
import { IntegrationKeysService, KeyAccess } from './integration-keys.service';

export interface IntegrationRequest extends LoggedRequest {
  headers: Record<string, string | string[] | undefined>;
  integration: { tenantId: string };
}

/** `X-API-Key` of an external system. Same subscription rule as SubscriptionGuard, which skips @Public routes. */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(
    private readonly keys: IntegrationKeysService,
    private readonly log: IntegrationLogService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<IntegrationRequest>();
    const access = await this.keys.findAccess(String(req.headers['x-api-key'] ?? ''));
    if (!access)
      throw new UnauthorizedException({
        code: 'API_KEY_INVALID',
        message: 'Unknown or revoked API key',
      });
    this.journal(context, req, access);

    const subscription = clientAccess(
      effectiveSubscriptionStatus({
        subscriptionStatus: access.subscription_status,
        trialEndsAt: access.trial_ends_at,
        licenseEndsAt: access.license_ends_at,
        isActive: access.is_active,
        activatedAt: access.activated_at,
      }),
    );
    if (subscription === 'NONE')
      throw denied('SUBSCRIPTION_INACTIVE', 'Access for this organisation is not available');
    if (req.method !== 'GET') {
      if (subscription !== 'WRITE')
        throw denied('SUBSCRIPTION_READ_ONLY', 'The organisation subscription is read-only');
      if (!access.can_write) throw denied('API_KEY_READ_ONLY', 'This key may only read');
    }
    bindTenant(access.tenant_id);
    req.integration = { tenantId: access.tenant_id };
    return true;
  }

  /** Here and not in an interceptor: refusals of this guard and of validation belong to the journal too. */
  private journal(context: ExecutionContext, req: IntegrationRequest, access: KeyAccess): void {
    const res = context.switchToHttp().getResponse<Response>();
    const started = performance.now();
    const json = res.json.bind(res);
    res.json = (answer: unknown) => {
      void this.log.write(access, req, res.statusCode, answer, performance.now() - started);
      return json(answer);
    };
  }
}

const denied = (code: string, message: string) =>
  new AppException(code, message, HttpStatus.FORBIDDEN);
