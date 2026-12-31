import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { hasPlatformPermission, PlatformPermission } from '../domain/platform-permissions';

export const PLATFORM_PERMISSION_KEY = 'platformPermission';

/** Names the platform permission a route requires. Without it the route needs any active platform grant. */
export const RequirePlatformPermission = (permission: PlatformPermission) =>
  SetMetadata(PLATFORM_PERMISSION_KEY, permission);

/**
 * Platform administration is a separate scope from tenant roles. The guard reads the grant from the
 * database on every request, so revoking it takes effect at once. Runs after the JWT guard.
 */
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(
    private readonly dataSource: DataSource,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const userId: string | undefined = req.user?.sub;
    const denied = () =>
      new ForbiddenException('Platform administration requires a platform administrator');
    // A PIN has 4 to 8 digits and no second factor: it opens warehouse work only.
    if (!userId || req.user.pin) throw denied();

    const [grant] = await this.dataSource.query(
      `SELECT pa.role FROM platform_admins pa
         JOIN users u ON u.id = pa.user_id
        WHERE pa.user_id = $1 AND pa.revoked_at IS NULL AND u.is_active = true`,
      [userId],
    );
    if (!grant) throw denied();

    const required = this.reflector.get<PlatformPermission | undefined>(
      PLATFORM_PERMISSION_KEY,
      context.getHandler(),
    );
    if (required && !hasPlatformPermission(grant.role as string, required)) {
      throw new ForbiddenException(
        'This platform action is not permitted for your administrator role',
      );
    }
    req.platformRole = grant.role;
    return true;
  }
}
