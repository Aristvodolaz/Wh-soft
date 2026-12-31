import { Column, Entity } from 'typeorm';
import { BaseEntity } from '../../../../shared/domain/entity.base';

/** One refresh session per device. The id is the access-token sid. */
@Entity('user_sessions')
export class UserSession extends BaseEntity {
  @Column({ name: 'user_id', type: 'uuid' })
  userId: string;

  @Column({ name: 'refresh_hash', type: 'varchar', length: 64 })
  refreshHash: string;

  @Column({ name: 'previous_refresh_hash', type: 'varchar', length: 64, nullable: true })
  previousRefreshHash: string | null;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ name: 'rotated_at', type: 'timestamptz', nullable: true })
  rotatedAt: Date | null;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt: Date | null;

  /** Opened with a PIN. Null: opened by a version that did not store it, known after the next refresh. */
  @Column({ type: 'boolean', nullable: true })
  pin: boolean | null;
}
