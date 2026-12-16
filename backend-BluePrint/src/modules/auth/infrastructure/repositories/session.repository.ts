import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { UserSession } from '../../domain/entities/user-session.entity';

export interface NewSession {
  id: string;
  tenantId: string;
  userId: string;
  refreshHash: string;
  expiresAt: Date;
}

@Injectable()
export class SessionRepository {
  constructor(
    @InjectRepository(UserSession)
    private readonly repo: Repository<UserSession>,
  ) {}

  async create(input: NewSession): Promise<void> {
    await this.repo.insert({
      id: input.id,
      tenantId: input.tenantId,
      userId: input.userId,
      refreshHash: input.refreshHash,
      previousRefreshHash: null,
      expiresAt: input.expiresAt,
      rotatedAt: null,
      revokedAt: null,
    });
  }

  async findById(id: string): Promise<UserSession | null> {
    return this.repo.findOne({ where: { id } });
  }

  /**
   * Swap the refresh hash only if the presented hash is still current.
   * The UPDATE is the compare-and-swap. Postgres returns [rows, rowCount] for UPDATE.
   */
  async rotate(id: string, oldHash: string, newHash: string, expiresAt: Date): Promise<boolean> {
    const raw: unknown = await this.repo.query(
      `UPDATE "user_sessions"
       SET "previous_refresh_hash" = "refresh_hash",
           "refresh_hash" = $1,
           "expires_at" = $2,
           "rotated_at" = now()
       WHERE "id" = $3
         AND "refresh_hash" = $4
         AND "revoked_at" IS NULL
         AND "expires_at" > now()`,
      [newHash, expiresAt, id, oldHash],
    );
    const affected = Array.isArray(raw) ? Number(raw[1] ?? 0) : 0;
    return affected > 0;
  }

  async revoke(id: string): Promise<void> {
    await this.repo.update({ id }, { revokedAt: new Date() });
  }
}
