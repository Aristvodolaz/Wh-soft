import { Controller, HttpCode, HttpStatus, Post, UseGuards } from '@nestjs/common';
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
  async login(@CurrentUser() user: User): Promise<TokenResponseDto> {
    return this.authService.login(user);
  }

  /**
   * POST /auth/refresh
   * Rotate tokens. Send the refresh token as Authorization: Bearer <token>.
   * The old refresh token is immediately invalidated (token rotation).
   */
  @Post('refresh')
  @Public() // Authenticated by the refresh token below, not by an access token
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard('jwt-refresh'))
  @ApiBearerAuth('refresh-token')
  @ApiOperation({ summary: 'Обновление пары access и refresh токенов' })
  @ApiBody({ type: RefreshTokenDto })
  @ApiOkResponse({ type: TokenResponseDto, description: 'New JWT token pair' })
  @ApiUnauthorizedResponse({ description: 'Refresh token invalid, expired, or reused' })
  async refresh(@CurrentUser() user: JwtRefreshPayload): Promise<TokenResponseDto> {
    return this.authService.refresh(user.refreshToken);
  }

  /**
   * POST /auth/mobile-pin
   * Numeric PIN authentication for WORKER role on mobile scanners.
   */
  @Post('mobile-pin')
  @Public()
  @HttpCode(HttpStatus.OK)
  @UseGuards(CredentialsAuthGuard('mobile-pin'))
  @Throttle({ default: { ttl: 60_000, limit: 10 } }) // Stricter rate limit
  @ApiOperation({ summary: 'Вход по мобильному PIN-коду (только для роли WORKER)' })
  @ApiBody({ type: MobilePinLoginDto })
  @ApiOkResponse({ type: TokenResponseDto, description: 'JWT token pair' })
  @ApiUnauthorizedResponse({ description: 'Invalid PIN or not a WORKER account' })
  async mobilePin(@CurrentUser() user: User): Promise<TokenResponseDto> {
    return this.authService.login(user);
  }

  /** Revoke the session in the access token. Other devices stay signed in. */
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthGuard('jwt')) // Not @Public: revoking a session needs the access token
  @ApiBearerAuth('JWT')
  @ApiOperation({ summary: 'Завершить текущую сессию' })
  async logout(@CurrentUser() user: JwtPayload): Promise<{ revoked: true }> {
    await this.authService.logout(user.sid, user.sub);
    return { revoked: true };
  }
}
