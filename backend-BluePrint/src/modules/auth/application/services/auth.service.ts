import { HttpStatus, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcryptjs';
import { randomUUID } from 'crypto';
import { bindTenant, runAsSystem } from '../../../../shared/database/tenant-context';
import { JwtPayload, pinRoleRaised } from '../../../../shared/decorators/current-user.decorator';
import { AppException } from '../../../../shared/exceptions/app.exception';
import { Role } from '../../../../shared/types/role.enum';
import { User } from '../../domain/entities/user.entity';
import { SessionRepository } from '../../infrastructure/repositories/session.repository';
import { TenantRepository } from '../../infrastructure/repositories/tenant.repository';
import { UserRepository } from '../../infrastructure/repositories/user.repository';
import { TokenResponseDto } from '../dto/token-response.dto';
import {
  LOGIN_LOCK_MS,
  MAX_FAILED_LOGINS,
  decideRefresh,
  digestRefreshToken,
  isLoginLocked,
} from './session-policy';
import { comparePassword, NO_PASSWORD_HASH, NO_PIN_HASH } from './password-check';
import { TwoFactorService } from './two-factor.service';

interface JwtConfig {
  secret: string;
  expiresIn: string;
  refreshSecret: string;
  refreshExpiresIn: string;
  mobilePinExpiresIn: string;
}

/** Convert a JWT expiresIn string ('1h', '15m', '7d') to seconds. */
function parseTtlToSeconds(value: string): number {
  const match = /^(\d+)([smhd])$/.exec(value);
  if (!match) return 3600;
  const n = parseInt(match[1], 10);
  switch (match[2]) {
    case 's':
      return n;
    case 'm':
      return n * 60;
    case 'h':
      return n * 3600;
    case 'd':
      return n * 86400;
    default:
      return 3600;
  }
}

/** The web waits for the cookie of the winner on this code; any other 401 ends the session. */
const refreshRaceLost = () =>
  new AppException('REFRESH_ROTATED', 'Refresh already rotated', HttpStatus.UNAUTHORIZED);

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly userRepository: UserRepository,
    private readonly tenantRepository: TenantRepository,
    private readonly sessions: SessionRepository,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  /**
   * Validate email + password credentials, and the second factor when the account has one.
   * Called by LocalStrategy — throws AppException (→ 401) on failure.
   */
  async validateUser(
    email: string,
    password: string,
    tenantSlug: string,
    code?: string,
  ): Promise<User> {
    const tenant = await runAsSystem(() => this.tenantRepository.findBySlug(tenantSlug));
    if (!tenant) {
      await comparePassword(password, NO_PASSWORD_HASH);
      this.logger.warn('Login attempt for an unknown tenant');
      throw AppException.unauthorized('Invalid credentials');
    }

    bindTenant(tenant.id);
    const user = await this.userRepository.findByEmail(email, tenant.id);
    if (!user) {
      await comparePassword(password, NO_PASSWORD_HASH);
      this.logger.warn('Login attempt for an unknown account');
      throw AppException.unauthorized('Invalid credentials');
    }

    this.assertNotLocked(user);

    if (!user.passwordHash) {
      throw AppException.unauthorized('Password login is not available for this account');
    }

    const passwordValid = await comparePassword(password, user.passwordHash);
    if (!passwordValid) {
      await this.userRepository.recordLoginFailure(user.id, MAX_FAILED_LOGINS, LOGIN_LOCK_MS);
      this.logger.warn(`Failed password login for user ${user.id}`);
      throw AppException.unauthorized('Invalid credentials');
    }

    const factor = await this.twoFactor.check(user, code);
    if (factor === 'missing') {
      // The failure counter stays: the password alone must not reset it between guesses of the code.
      throw new AppException(
        'TWO_FACTOR_REQUIRED',
        'Введите код из приложения-аутентификатора. Если поля для кода нет, войдите через веб-панель',
        HttpStatus.UNAUTHORIZED,
      );
    }
    if (factor === 'wrong') {
      await this.userRepository.recordLoginFailure(user.id, MAX_FAILED_LOGINS, LOGIN_LOCK_MS);
      this.logger.warn(`Failed second factor for user ${user.id}`);
      throw new AppException(
        'TWO_FACTOR_INVALID',
        'Код не подошёл. Дождитесь нового кода и повторите',
        HttpStatus.UNAUTHORIZED,
      );
    }

    await this.userRepository.clearLoginAttempts(user.id);
    return user;
  }

  /**
   * Validate mobile PIN credentials.
   * Only available to WORKER role accounts.
   * Called by MobilePinStrategy.
   */
  async validatePin(email: string, pin: string, tenantSlug: string): Promise<User> {
    const tenant = await runAsSystem(() => this.tenantRepository.findBySlug(tenantSlug));
    if (!tenant) {
      await comparePassword(pin, NO_PIN_HASH);
      throw AppException.unauthorized('Invalid credentials');
    }

    bindTenant(tenant.id);
    const user = await this.userRepository.findByEmail(email, tenant.id);
    if (!user) {
      await comparePassword(pin, NO_PIN_HASH);
      throw AppException.unauthorized('Invalid credentials');
    }

    this.assertNotLocked(user);

    if (user.role !== Role.WORKER) {
      throw AppException.forbidden('PIN authentication is only available for warehouse workers');
    }

    if (!user.pinHash) {
      throw AppException.unauthorized('PIN login is not configured for this account');
    }

    const pinValid = await comparePassword(pin, user.pinHash);
    if (!pinValid) {
      await this.userRepository.recordLoginFailure(user.id, MAX_FAILED_LOGINS, LOGIN_LOCK_MS);
      this.logger.warn(`Failed PIN login for user ${user.id}`);
      throw AppException.unauthorized('Invalid credentials');
    }

    await this.userRepository.clearLoginAttempts(user.id);
    return user;
  }

  /**
   * Issue a new device session. Other sessions for this user stay valid.
   */
  async login(user: User, pin = false): Promise<TokenResponseDto> {
    const sessionId = randomUUID();
    const tokens = await this.generateTokenPair(user, sessionId, pin);
    await this.sessions.create({
      id: sessionId,
      tenantId: user.tenantId,
      userId: user.id,
      refreshHash: digestRefreshToken(tokens.refreshToken),
      expiresAt: new Date(Date.now() + parseTtlToSeconds(this.sessionTtl(pin)) * 1000),
      pin,
    });
    await this.userRepository.updateLastLogin(user.id);

    this.logger.log(`User ${user.id} logged in`);
    return tokens;
  }

  /**
   * Rotate one session. A lost parallel race does not revoke the winner.
   * Reuse of an older refresh token revokes that session only.
   */
  async refresh(incomingRefreshToken: string): Promise<TokenResponseDto> {
    const payload = this.readRefreshPayload(incomingRefreshToken);
    const presentedHash = digestRefreshToken(incomingRefreshToken);
    const session = await this.sessions.findById(payload.sid as string);
    const decision = decideRefresh(session, presentedHash, Date.now());

    if (decision === 'closed' || !session) {
      throw AppException.unauthorized('Session is no longer valid');
    }
    if (decision === 'race') {
      throw refreshRaceLost();
    }
    if (decision === 'reuse') {
      this.logger.warn(`Refresh token reuse for session ${session.id}`);
      await this.sessions.revoke(session.id);
      throw AppException.unauthorized('Refresh token reuse detected. Please log in again.');
    }

    const user = await this.userRepository.findById(payload.sub, payload.tenantId);
    const tenant = await this.tenantRepository.findActiveById(payload.tenantId);
    const pin = payload.pin === true;
    if (
      !user ||
      !user.isActive ||
      user.id !== session.userId ||
      !tenant ||
      pinRoleRaised(pin, user.role)
    ) {
      await this.sessions.revoke(session.id);
      throw AppException.unauthorized('Session is no longer valid');
    }

    const tokens = await this.generateTokenPair(user, session.id, pin);
    const rotated = await this.sessions.rotate(
      session.id,
      presentedHash,
      digestRefreshToken(tokens.refreshToken),
      new Date(Date.now() + parseTtlToSeconds(this.sessionTtl(pin)) * 1000),
      pin,
    );
    if (rotated) return tokens;

    const again = await this.sessions.findById(session.id);
    const second = decideRefresh(again, presentedHash, Date.now());
    if (second === 'reuse') {
      await this.sessions.revoke(session.id);
      throw AppException.unauthorized('Refresh token reuse detected. Please log in again.');
    }
    throw refreshRaceLost();
  }

  /** Revoke the caller's session. Other devices stay signed in. */
  async logout(sessionId: string | undefined, userId: string): Promise<void> {
    if (!sessionId) return;
    const session = await this.sessions.findById(sessionId);
    if (!session || session.userId !== userId || session.revokedAt) return;
    await this.sessions.revoke(sessionId);
  }

  /** Hash a plain-text password at bcrypt cost factor 12. */
  async hashPassword(password: string): Promise<string> {
    return bcrypt.hash(password, 12);
  }

  /** Hash a numeric PIN at bcrypt cost factor 10. */
  async hashPin(pin: string): Promise<string> {
    return bcrypt.hash(pin, 10);
  }

  private assertNotLocked(user: User): void {
    if (isLoginLocked(user)) {
      throw AppException.unauthorized('Too many attempts. Try again later.');
    }
  }

  private readRefreshPayload(token: string): JwtPayload {
    let payload: JwtPayload;
    try {
      payload = this.jwtService.verify<JwtPayload>(token, {
        secret: this.configService.get<string>('jwt.refreshSecret'),
      });
    } catch {
      throw AppException.unauthorized('Refresh token is invalid or has expired');
    }
    if (!payload.sid || payload.typ !== 'refresh' || !payload.jti) {
      throw AppException.unauthorized('Refresh token is invalid or has expired');
    }
    return payload;
  }

  private jwtConfig(): JwtConfig {
    const jwtConfig = this.configService.get<JwtConfig>('jwt');
    if (!jwtConfig?.secret || !jwtConfig.refreshSecret) {
      throw AppException.unauthorized('Refresh token is invalid or has expired');
    }
    return jwtConfig;
  }

  /** How long a session lives without a refresh. A PIN is short, so its session is too. */
  private sessionTtl(pin: boolean): string {
    const jwtConfig = this.jwtConfig();
    return pin ? jwtConfig.mobilePinExpiresIn : jwtConfig.refreshExpiresIn;
  }

  private async generateTokenPair(
    user: User,
    sessionId: string,
    pin: boolean,
  ): Promise<TokenResponseDto> {
    const jwtConfig = this.jwtConfig();
    const accessPayload: JwtPayload = {
      sub: user.id,
      email: user.email ?? '',
      tenantId: user.tenantId,
      role: user.role,
      sid: sessionId,
      typ: 'access',
      ...(pin ? { pin } : {}),
      ...(typeof user.canWrite === 'boolean' ? { can_write: user.canWrite } : {}),
      ...(Array.isArray(user.readWarehouseIds) ? { read_warehouses: user.readWarehouseIds } : {}),
    };
    const refreshPayload: JwtPayload = {
      ...accessPayload,
      typ: 'refresh',
      jti: randomUUID(),
    };

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(accessPayload, {
        secret: jwtConfig.secret,
        expiresIn: jwtConfig.expiresIn,
      }),
      this.jwtService.signAsync(refreshPayload, {
        secret: jwtConfig.refreshSecret,
        expiresIn: this.sessionTtl(pin),
      }),
    ]);

    return {
      accessToken,
      refreshToken,
      role: user.role,
      expiresIn: parseTtlToSeconds(jwtConfig.expiresIn),
    };
  }
}
