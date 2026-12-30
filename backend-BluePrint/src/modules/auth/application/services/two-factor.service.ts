import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'crypto';
import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, EntityManager } from 'typeorm';
import { rowsOf } from '../../../../shared/database/rows-of';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { User } from '../../domain/entities/user.entity';
import { base32, matchTotpStep } from '../../domain/totp';
import { UserRepository } from '../../infrastructure/repositories/user.repository';
import { comparePassword, NO_PASSWORD_HASH } from './password-check';
import { isLoginLocked, LOGIN_LOCK_MS, MAX_FAILED_LOGINS } from './session-policy';

export type SecondFactor = 'off' | 'missing' | 'wrong' | 'ok';

export interface TwoFactorStatus {
  /** The account is privileged and the server has a key to protect the secret. */
  available: boolean;
  enabled: boolean;
  required: boolean;
  recoveryCodesLeft: number;
}

const RECOVERY_CODES = 10;
const PRIVILEGED = `(u.role = 'SUPER_ADMIN' OR EXISTS (
  SELECT 1 FROM platform_admins pa WHERE pa.user_id = u.id AND pa.revoked_at IS NULL))`;

/** 80 random bits, so a plain fast hash is enough: there is nothing to guess. */
const hashRecoveryCode = (plain: string) => createHash('sha256').update(plain).digest('hex');

/** Second factor of platform administrators and SUPER_ADMIN: TOTP or a one-time recovery code. */
@Injectable()
export class TwoFactorService {
  private readonly logger = new Logger(TwoFactorService.name);

  constructor(
    private readonly db: DataSource,
    private readonly users: UserRepository,
    private readonly config: ConfigService,
  ) {}

  async status(userId: string): Promise<TwoFactorStatus> {
    const [row] = await this.db.query(
      `SELECT ${PRIVILEGED} AS privileged, f.enabled_at IS NOT NULL AS enabled,
              coalesce(cardinality(f.recovery_hashes), 0) AS codes
         FROM users u LEFT JOIN user_two_factor f ON f.user_id = u.id WHERE u.id = $1`,
      [userId],
    );
    return {
      available: !!row?.privileged && !!this.config.get<string>('TWO_FACTOR_KEY'),
      enabled: !!row?.enabled,
      required: !!row?.privileged && process.env.TWO_FACTOR_REQUIRED === 'true',
      recoveryCodesLeft: row?.enabled ? row.codes : 0,
    };
  }

  /** Issues a secret. The password is asked again: a stolen session must not lock the owner out. */
  async setup(
    userId: string,
    tenantId: string,
    password: string,
  ): Promise<{ secret: string; otpauthUrl: string }> {
    if (!(await this.status(userId)).available) throw this.unavailable();
    const user = await this.activeUser(userId, tenantId);
    if (!(await comparePassword(password, user.passwordHash ?? NO_PASSWORD_HASH))) {
      await this.users.recordLoginFailure(userId, MAX_FAILED_LOGINS, LOGIN_LOCK_MS);
      throw AppException.unprocessable('Неверный пароль');
    }
    const secret = randomBytes(20);
    const saved = rowsOf(
      await this.db.query(
        `INSERT INTO user_two_factor (user_id, tenant_id, secret) VALUES ($1, $2, $3)
         ON CONFLICT (user_id) DO UPDATE SET secret = EXCLUDED.secret, created_at = now()
           WHERE user_two_factor.enabled_at IS NULL
         RETURNING user_id`,
        [userId, tenantId, this.encrypt(secret, userId)],
      ),
    );
    if (!saved.length) throw AppException.conflict('Двухфакторный вход уже включён');
    const text = base32(secret);
    const label = encodeURIComponent(`Инвентум:${user.email}`);
    return {
      secret: text,
      otpauthUrl: `otpauth://totp/${label}?secret=${text}&issuer=${encodeURIComponent('Инвентум')}`,
    };
  }

  /** Turns the factor on after a correct code and closes the other sessions. Codes are shown only here. */
  async enable(
    userId: string,
    tenantId: string,
    sessionId: string,
    code: string,
  ): Promise<{ recoveryCodes: string[] }> {
    const [row] = await this.db.query(
      `SELECT secret FROM user_two_factor WHERE user_id = $1 AND enabled_at IS NULL`,
      [userId],
    );
    if (!row) throw AppException.conflict('Сначала получите новый код настройки');
    const step = matchTotpStep(this.decrypt(row.secret, userId), normalize(code), Date.now());
    if (step === null) throw this.wrongCode();

    const plain = Array.from({ length: RECOVERY_CODES }, () => base32(randomBytes(10)));
    await this.db.transaction(async (m) => {
      const done = rowsOf(
        await m.query(
          `UPDATE user_two_factor SET enabled_at = now(), last_step = $2, recovery_hashes = $3
            WHERE user_id = $1 AND enabled_at IS NULL AND secret = $4 RETURNING user_id`,
          [userId, step, plain.map(hashRecoveryCode), row.secret],
        ),
      );
      if (!done.length) throw AppException.conflict('Сначала получите новый код настройки');
      await m.query(
        `UPDATE user_sessions SET revoked_at = now()
          WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL`,
        [userId, sessionId],
      );
      await this.audit(m, tenantId, userId, 'TWO_FACTOR_ENABLED');
    });
    return { recoveryCodes: plain.map((c) => c.match(/.{4}/g)!.join('-')) };
  }

  /** Only with a current or a recovery code; wrong codes count as failed sign-ins. */
  async disable(userId: string, tenantId: string, code: string): Promise<void> {
    const user = await this.activeUser(userId, tenantId);
    const factor = await this.check(user, code);
    if (factor === 'off') throw AppException.conflict('Двухфакторный вход не включён');
    if (factor !== 'ok') {
      await this.users.recordLoginFailure(userId, MAX_FAILED_LOGINS, LOGIN_LOCK_MS);
      throw this.wrongCode();
    }
    await this.db.transaction(async (m) => {
      await m.query(`DELETE FROM user_two_factor WHERE user_id = $1`, [userId]);
      await this.audit(m, tenantId, userId, 'TWO_FACTOR_DISABLED');
    });
    await this.users.clearLoginAttempts(userId);
  }

  /** Checks and spends a code: neither a TOTP step nor a recovery code passes twice, even in parallel. */
  async check(user: Pick<User, 'id' | 'tenantId'>, code?: string): Promise<SecondFactor> {
    const [row] = await this.db.query(
      `SELECT secret FROM user_two_factor WHERE user_id = $1 AND enabled_at IS NOT NULL`,
      [user.id],
    );
    if (!row) return 'off';
    const plain = normalize(code ?? '');
    if (!plain) return 'missing';

    if (/^\d{6}$/.test(plain)) {
      const step = matchTotpStep(this.decrypt(row.secret, user.id), plain, Date.now());
      if (step === null) return 'wrong';
      const spent = await this.db.query(
        `UPDATE user_two_factor SET last_step = $2 WHERE user_id = $1 AND last_step < $2 RETURNING user_id`,
        [user.id, step],
      );
      return rowsOf(spent).length ? 'ok' : 'wrong';
    }

    const spent = await this.db.query(
      `UPDATE user_two_factor SET recovery_hashes = array_remove(recovery_hashes, $2::text)
        WHERE user_id = $1 AND $2::text = ANY(recovery_hashes) RETURNING user_id`,
      [user.id, hashRecoveryCode(plain)],
    );
    if (!rowsOf(spent).length) return 'wrong';
    await this.audit(this.db.manager, user.tenantId, user.id, 'TWO_FACTOR_RECOVERY_CODE_USED');
    return 'ok';
  }

  private async activeUser(userId: string, tenantId: string): Promise<User> {
    const user = await this.users.findById(userId, tenantId);
    if (!user?.isActive) throw AppException.unauthorized('Session is no longer valid');
    if (isLoginLocked(user))
      throw AppException.unprocessable('Too many attempts. Try again later.');
    return user;
  }

  private async audit(m: EntityManager, tenantId: string, userId: string, action: string) {
    await m.query(
      `INSERT INTO admin_actions (tenant_id, actor_id, action, target_id, detail) VALUES ($1, $2, $3, $2, '{}'::jsonb)`,
      [tenantId, userId, action],
    );
  }

  private wrongCode(): AppException {
    return new AppException(
      'TWO_FACTOR_INVALID',
      'Код не подошёл. Дождитесь нового кода и повторите',
      HttpStatus.UNPROCESSABLE_ENTITY,
    );
  }

  private unavailable(): AppException {
    return new AppException(
      'TWO_FACTOR_UNAVAILABLE',
      'Двухфакторный вход недоступен для этой учётной записи или не настроен на сервере',
      HttpStatus.FORBIDDEN,
    );
  }

  /** AES-256-GCM; the user id is authenticated too, so a secret copied to another row does not open. */
  private encrypt(secret: Buffer, userId: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key(), iv).setAAD(Buffer.from(userId));
    const body = Buffer.concat([cipher.update(secret), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }

  private decrypt(stored: string, userId: string): Buffer {
    const raw = Buffer.from(stored, 'base64');
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.key(), raw.subarray(0, 12))
        .setAAD(Buffer.from(userId))
        .setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]);
    } catch {
      this.logger.error(
        'TWO_FACTOR_KEY is missing or differs from the key the secret was saved with',
      );
      throw new AppException(
        'TWO_FACTOR_KEY_MISMATCH',
        'Сервер не может проверить код. Войдите по резервному коду и сообщите администратору сервера',
        HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  }

  private key(): Buffer {
    return Buffer.from(this.config.get<string>('TWO_FACTOR_KEY') ?? '', 'hex');
  }
}

/** People type codes with spaces and dashes. */
function normalize(code: string): string {
  return code.replace(/[\s-]/g, '').toUpperCase();
}
