import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import { SessionRepository } from '../../infrastructure/repositories/session.repository';
import { TenantRepository } from '../../infrastructure/repositories/tenant.repository';
import { UserRepository } from '../../infrastructure/repositories/user.repository';

/**
 * Access checks the database on every request.
 * Inactive user, inactive tenant, or a revoked session is rejected immediately.
 * The role on request.user is the current database role, not the role frozen in the token.
 */
@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'jwt') {
  constructor(
    configService: ConfigService,
    private readonly users: UserRepository,
    private readonly tenants: TenantRepository,
    private readonly sessions: SessionRepository,
  ) {
    super({
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.get<string>('jwt.secret'),
    });
  }

  async validate(payload: JwtPayload): Promise<JwtPayload> {
    if (!payload.sub || !payload.tenantId || !payload.sid) {
      throw new UnauthorizedException('Invalid or expired token');
    }

    const user = await this.users.findById(payload.sub, payload.tenantId);
    const tenant = await this.tenants.findActiveById(payload.tenantId);
    const session = await this.sessions.findById(payload.sid);
    const sessionOpen =
      session &&
      !session.revokedAt &&
      session.userId === payload.sub &&
      session.expiresAt.getTime() > Date.now();

    if (!user || !user.isActive || !tenant || !sessionOpen) {
      throw new UnauthorizedException('Session is no longer valid');
    }

    return {
      ...payload,
      email: user.email ?? payload.email,
      role: user.role,
    };
  }
}
