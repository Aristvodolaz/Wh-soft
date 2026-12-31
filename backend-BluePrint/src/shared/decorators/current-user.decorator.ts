import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { Role } from '../types/role.enum';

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
  /** Session opened with a PIN: it keeps the PIN lifetime when rotated and never opens platform administration. */
  pin?: boolean;
  /** Optional explicit per-user write permission (live DB value overrides token claim). */
  can_write?: boolean | null;
  /** Optional explicit allowed warehouse UUID list; empty array denies all, null/undefined = tenant-wide. */
  read_warehouses?: string[] | null;
  /** Live: TWO_FACTOR_REQUIRED is on and this privileged user has not turned the second factor on yet. */
  two_factor_missing?: boolean;
  iat?: number;
  exp?: number;
}

/** A PIN is enough for a warehouse worker only: a raised role asks for the password again. */
export const pinRoleRaised = (pin: boolean | undefined, role: string): boolean =>
  pin === true && role !== Role.WORKER;

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): JwtPayload => {
    const request = ctx.switchToHttp().getRequest();
    return request.user;
  },
);
