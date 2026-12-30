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
  /** Refresh token of a session opened with a PIN: it keeps the PIN lifetime when rotated. */
  pin?: boolean;
  /** Optional explicit per-user write permission (live DB value overrides token claim). */
  can_write?: boolean | null;
  /** Optional explicit allowed warehouse UUID list; empty array denies all, null/undefined = tenant-wide. */
  read_warehouses?: string[] | null;
  iat?: number;
  exp?: number;
}

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): JwtPayload => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);
