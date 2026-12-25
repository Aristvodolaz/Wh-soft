import {
  ConflictException,
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { PLATFORM_ROLES, PlatformRole } from '../domain/platform-permissions';
import { writePlatformAudit } from './platform-audit';

/**
 * Grants and revokes platform administration roles. Only a PLATFORM_SUPER_ADMIN reaches these
 * (the controller requires PLATFORM_ADMINS_MANAGE). The last active super administrator cannot be removed.
 */
@Injectable()
export class PlatformAdminsService {
  constructor(private readonly dataSource: DataSource) {}

  async grant(actorId: string, userId: string, role: PlatformRole, reason: string): Promise<void> {
    if (!(PLATFORM_ROLES as readonly string[]).includes(role))
      throw new BadRequestException('unknown platform role');
    const why = (reason ?? '').trim();
    if (!why) throw new BadRequestException('reason is required');

    await this.dataSource.transaction(async (m) => {
      const [user] = await m.query(`SELECT id, is_active FROM users WHERE id = $1 FOR UPDATE`, [
        userId,
      ]);
      if (!user || !user.is_active) throw new NotFoundException('active user not found');

      const [existing] = await m.query(
        `SELECT role, revoked_at FROM platform_admins WHERE user_id = $1 FOR UPDATE`,
        [userId],
      );
      if (existing && !existing.revoked_at)
        throw new ConflictException('the user already holds a platform role');

      if (existing) {
        await m.query(
          `UPDATE platform_admins SET role = $2, granted_at = now(), revoked_at = NULL WHERE user_id = $1`,
          [userId, role],
        );
      } else {
        await m.query(`INSERT INTO platform_admins (user_id, role) VALUES ($1, $2)`, [
          userId,
          role,
        ]);
      }
      await writePlatformAudit(
        m,
        actorId,
        null,
        'PLATFORM_ROLE_GRANTED',
        null,
        { userId, role },
        why,
      );
    });
  }

  async revoke(actorId: string, userId: string, reason: string): Promise<void> {
    const why = (reason ?? '').trim();
    if (!why) throw new BadRequestException('reason is required');

    await this.dataSource.transaction(async (m) => {
      // Lock every active super administrator first. A concurrent revoke waits here, then re-checks
      // the count against committed state, so the last one cannot be removed by two requests at once.
      const supers = await m.query(
        `SELECT user_id FROM platform_admins WHERE role = 'PLATFORM_SUPER_ADMIN' AND revoked_at IS NULL FOR UPDATE`,
      );
      const [target] = await m.query(
        `SELECT role FROM platform_admins WHERE user_id = $1 AND revoked_at IS NULL FOR UPDATE`,
        [userId],
      );
      if (!target) throw new NotFoundException('no active platform role for this user');

      if (target.role === 'PLATFORM_SUPER_ADMIN') {
        const others = supers.filter((r: { user_id: string }) => r.user_id !== userId).length;
        if (others === 0)
          throw new ConflictException('cannot revoke the last active platform super administrator');
      }

      await m.query(`UPDATE platform_admins SET revoked_at = now() WHERE user_id = $1`, [userId]);
      await writePlatformAudit(
        m,
        actorId,
        null,
        'PLATFORM_ROLE_REVOKED',
        { userId, role: target.role },
        null,
        why,
      );
    });
  }
}
