import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { bindTenant } from '../../../../shared/database/tenant-context';
import { JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import { readRefreshCookie } from '../../interface/web-session';

export type JwtRefreshPayload = JwtPayload & { refreshToken: string };

/**
 * JwtRefreshStrategy — validates the long-lived refresh token.
 *
 * Web sends the token in the HttpOnly cookie, Android in Authorization: Bearer.
 * The cookie wins when both are present (a web logout may also carry an access token).
 * The raw token string is attached to the payload so the service can validate
 * it against the stored hash (rotation check).
 */
const extractRefreshToken = (req: Request): string | null =>
  readRefreshCookie(req) ?? ExtractJwt.fromAuthHeaderAsBearerToken()(req);

@Injectable()
export class JwtRefreshStrategy extends PassportStrategy(Strategy, 'jwt-refresh') {
  constructor(configService: ConfigService) {
    super({
      jwtFromRequest: extractRefreshToken,
      ignoreExpiration: false,
      secretOrKey: configService.get<string>('jwt.refreshSecret'),
      passReqToCallback: true,
    });
  }

  validate(req: Request, payload: JwtPayload): JwtRefreshPayload {
    bindTenant(payload.tenantId);
    // Extract the raw token so AuthService can compare it against the stored hash
    return { ...payload, refreshToken: extractRefreshToken(req) ?? '' };
  }
}
