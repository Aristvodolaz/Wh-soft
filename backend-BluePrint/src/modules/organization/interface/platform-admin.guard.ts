import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

/**
 * Platform administration is a separate scope from tenant roles. The guard checks the database on
 * every request, so revoking a platform grant takes effect at once. Runs after the JWT guard.
 */
@Injectable()
export class PlatformAdminGuard implements CanActivate {
  constructor(private readonly dataSource: DataSource) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const userId: string | undefined = req.user?.sub;
    if (!userId) throw new ForbiddenException('Platform administration requires a platform administrator');
    const rows = await this.dataSource.query(
      `SELECT 1 FROM platform_admins WHERE user_id = $1 AND revoked_at IS NULL`,
      [userId],
    );
    if (!rows.length) throw new ForbiddenException('Platform administration requires a platform administrator');
    return true;
  }
}
