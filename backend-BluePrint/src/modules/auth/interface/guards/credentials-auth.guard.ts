import {
  BadRequestException,
  CanActivate,
  Injectable,
  Type,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/**
 * Passport guard for credential login (local, mobile-pin).
 *
 * passport-local answers an empty or partial body with info.message 'Missing credentials'
 * (status 400). AuthGuard's default handleRequest discards that and throws a generic 401,
 * which is the empty-body 401 this guard removes. Wrong credentials stay a generic 401.
 */
export function CredentialsAuthGuard(strategy: string): Type<CanActivate> {
  @Injectable()
  class Guard extends AuthGuard(strategy) {
    handleRequest<TUser>(err: unknown, user: TUser, info?: { message?: string }): TUser {
      if (err) throw err;
      if (!user) {
        if (info?.message === 'Missing credentials') {
          throw new BadRequestException('Missing credentials');
        }
        throw new UnauthorizedException('Invalid credentials');
      }
      return user;
    }
  }
  return Guard;
}
