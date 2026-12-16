import { createParamDecorator, ExecutionContext } from '@nestjs/common';

export interface JwtPayload {
  sub: string;
  email: string;
  tenantId: string;
  role: string;
  /** Session id. Present on tokens issued after session rotation. */
  sid?: string;
  typ?: 'access' | 'refresh';
  /** Unique id of this refresh token. Two tokens with the same iat still differ. */
  jti?: string;
  iat?: number;
  exp?: number;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): JwtPayload => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);
