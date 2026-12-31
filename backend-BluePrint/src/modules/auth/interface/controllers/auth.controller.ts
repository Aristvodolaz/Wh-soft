import {
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { CurrentUser, JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import { Public } from '../../../../shared/decorators/public.decorator';
import { AuthService } from '../../application/services/auth.service';
import { LoginDto } from '../../application/dto/login.dto';
import { MobilePinLoginDto } from '../../application/dto/mobile-pin-login.dto';
import { RefreshTokenDto } from '../../application/dto/refresh-token.dto';
import { TokenResponseDto } from '../../application/dto/token-response.dto';
import { JwtRefreshPayload } from '../../application/strategies/jwt-refresh.strategy';
import { User } from '../../domain/entities/user.entity';
import { CredentialsAuthGuard } from '../guards/credentials-auth.guard';
import {
  WebSessionCsrfGuard,
  clearRefreshCookie,
  isWebClient,
  readRefreshCookie,
  setRefreshCookie,
} from '../web-session';

type IssuedTokens = TokenResponseDto | Omit<TokenResponseDto, 'refreshToken'>;

/** Web (X-Client: web) gets the refresh token as an HttpOnly cookie and never sees it in JSON. */
function deliver(req: Request, res: Response, tokens: TokenResponseDto): IssuedTokens {
  if (!isWebClient(req)) return tokens;
  setRefreshCookie(res, tokens.refreshToken);
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { refreshToken: _omit, ...rest } = tokens;
  return rest;
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(private readonly authService: AuthService) {}

  /**
   * POST /auth/login
   * Email + password login. Returns access + refresh token pair.
   */
  @Post('login')
  @Public() // Issues tokens, so it cannot require one
  @HttpCode(HttpStatus.OK)
  @UseGuards(CredentialsAuthGuard('local'))
  @Throttle({ default: { ttl: 60_000, limit: 10 } }) // Stricter rate limit on login
  @ApiOperation({ summary: 'Вход через email и пароль' })
  @ApiBody({ type: LoginDto })
  @ApiOkResponse({ type: TokenResponseDto, description: 'JWT token pair' })
  @ApiUnauthorizedResponse({ description: 'Invalid credentials or inactive account' })
  async login(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IssuedTokens> {
    return deliver(req, res, await this.authService.login(user));
  }

  /**
   * POST /auth/refresh
   * Rotate tokens. Android sends the refresh token as Authorization: Bearer <token>;
   * web sends the HttpOnly cookie plus X-Client: web from an allowed Origin (CSRF guard).
   * The old refresh token is immediately invalidated (token rotation).
   */
  @Post('refresh')
  @Public() // Authenticated by the refresh token below, not by an access token
  @HttpCode(HttpStatus.OK)
  @UseGuards(WebSessionCsrfGuard, AuthGuard('jwt-refresh'))
  @ApiBearerAuth('refresh-token')
  @ApiOperation({ summary: 'Обновление пары access и refresh токенов' })
  @ApiBody({ type: RefreshTokenDto })
  @ApiOkResponse({ type: TokenResponseDto, description: 'New JWT token pair' })
  @ApiUnauthorizedResponse({ description: 'Refresh token invalid, expired, or reused' })
  async refresh(
    @CurrentUser() user: JwtRefreshPayload,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IssuedTokens> {
    return deliver(req, res, await this.authService.refresh(user.refreshToken));
  }

  /**
   * POST /auth/mobile-pin
   * Numeric PIN authentication for WORKER role on mobile scanners.
   */
  @Post('mobile-pin')
  @Public()
  @HttpCode(HttpStatus.OK)
  @UseGuards(CredentialsAuthGuard('mobile-pin'))
  @Throttle({ default: { ttl: 60_000, limit: 30 } }) // One shift signs in from one address; each account locks after 5 failures
  @ApiOperation({ summary: 'Вход по мобильному PIN-коду (только для роли WORKER)' })
  @ApiBody({ type: MobilePinLoginDto })
  @ApiOkResponse({ type: TokenResponseDto, description: 'JWT token pair' })
  @ApiUnauthorizedResponse({ description: 'Invalid PIN or not a WORKER account' })
  async mobilePin(
    @CurrentUser() user: User,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<IssuedTokens> {
    return deliver(req, res, await this.authService.login(user, true));
  }

  /**
   * Revoke the caller's session. Other devices stay signed in.
   * Authenticated by the access token (Bearer) or, for web, by the refresh cookie, so an expired
   * access token does not leave the cookie behind. The cookie is cleared with Max-Age=0.
   */
  @Post('logout')
  @Public() // The guards below authenticate; @Public only skips the global access-token guard
  @HttpCode(HttpStatus.OK)
  @UseGuards(WebSessionCsrfGuard, AuthGuard(['jwt', 'jwt-refresh']))
  @ApiBearerAuth('JWT')
  @ApiOperation({ summary: 'Завершить текущую сессию' })
  async logout(
    @CurrentUser() user: JwtPayload,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ): Promise<{ revoked: true }> {
    await this.authService.logout(user.sid, user.sub);
    if (isWebClient(req) || readRefreshCookie(req)) clearRefreshCookie(res);
    return { revoked: true };
  }

  /**
   * GET /auth/me
   * Returns live DB-verified access profile loaded by JwtStrategy.validate().
   * Used by INVENTUM AI on every turn so warehouse ACL revocation AND restoration
   * take effect immediately on an open session without logout or JWT refresh.
   */
  @Get('me')
  @ApiBearerAuth('JWT')
  @Header('Cache-Control', 'no-store, private')
  @ApiOperation({ summary: 'Живой профиль прав текущего пользователя из БД' })
  me(@CurrentUser() user: JwtPayload): {
    sub: string;
    tenantId: string;
    email: string | null;
    role: string;
    canWrite: boolean | null;
    can_write: boolean | null;
    readWarehouses: string[] | null;
    read_warehouses: string[] | null;
  } {
    const rw = Array.isArray(user.read_warehouses) ? [...user.read_warehouses] : null;
    const cw = typeof user.can_write === 'boolean' ? user.can_write : null;
    return {
      sub: String(user.sub),
      tenantId: String(user.tenantId),
      email: user.email ?? null,
      role: String(user.role),
      canWrite: cw,
      can_write: cw,
      readWarehouses: rw,
      read_warehouses: rw,
    };
  }
}
