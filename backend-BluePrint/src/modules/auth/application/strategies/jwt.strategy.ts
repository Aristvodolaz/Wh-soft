import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { createSecretKey } from 'crypto';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { bindTenant } from '../../../../shared/database/tenant-context';
import { JwtPayload, pinRoleRaised } from '../../../../shared/decorators/current-user.decorator';
import {
  OpenAccess,
  SessionRepository,
} from '../../infrastructure/repositories/session.repository';

/** The organisation state read together with the session; SubscriptionGuard judges it. */
export interface AccessRequest {
  tenantAccess?: Pick<
    OpenAccess,
    | 'subscription_status'
    | 'trial_ends_at'
    | 'license_ends_at'
    | 'is_active'
    | 'activated_at'
    | 'plan_modules'
  >;
}

/**
 * Access checks the database on every request.
 * Inactive user, inactive tenant, or a revoked session is rejected immediately.
 * The role on request.user is the current database role, not the role frozen in the token.
 * Controllers repeat the global guard with AuthGuard('jwt'): the second pass reuses the answer of the
 * same request. Nothing is kept between requests.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  private readonly checked = new WeakMap<object, Promise<JwtPayload>>();

  constructor(
    configService: ConfigService,
    private readonly sessions: SessionRepository,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      // A ready key: from a string, jsonwebtoken first tries to parse a public key on every request,
      // which took a third of the CPU time under load.
      secretOrKey: createSecretKey(Buffer.from(configService.getOrThrow<string>('jwt.secret'))),
      passReqToCallback: true,
    });
  }

  validate(request: AccessRequest, payload: JwtPayload): Promise<JwtPayload> {
    let result = this.checked.get(request);
    if (!result) {
      result = this.check(request, payload);
      this.checked.set(request, result);
    }
    return result;
  }

  private async check(request: AccessRequest, payload: JwtPayload): Promise<JwtPayload> {
    if (!payload.sub || !payload.tenantId || !payload.sid) {
      throw new UnauthorizedException('Invalid or expired token');
    }

    bindTenant(payload.tenantId); // from the verified token; the session itself is read inside this organisation
    const access = await this.sessions.findOpenAccess(payload.sid, payload.sub, payload.tenantId);
    if (!access || pinRoleRaised(payload.pin, access.role))
      throw new UnauthorizedException('Session is no longer valid');
    request.tenantAccess = access;

    return {
      ...payload,
      email: access.email ?? payload.email,
      role: access.role,
      can_write: access.can_write ?? null,
      two_factor_missing: access.two_factor_missing === true,
      read_warehouses: Array.isArray(access.read_warehouse_ids) ? access.read_warehouse_ids : null,
    };
  }
}
