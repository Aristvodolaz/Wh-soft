import { Body, Controller, Get, Header, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, JwtPayload } from '../../../../shared/decorators/current-user.decorator';
import { TwoFactorCodeDto, TwoFactorSetupDto } from '../../application/dto/two-factor.dto';
import { TwoFactorService } from '../../application/services/two-factor.service';

/** The caller's own second factor. The path starts with auth/: it works in every subscription state. */
@ApiTags('auth')
@ApiBearerAuth('JWT')
@Controller('auth/2fa')
export class TwoFactorController {
  constructor(private readonly twoFactor: TwoFactorService) {}

  @Get()
  @ApiOperation({ summary: 'Состояние двухфакторного входа' })
  status(@CurrentUser() user: JwtPayload) {
    return this.twoFactor.status(user.sub);
  }

  /** The secret appears only in this response. */
  @Post('setup')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @ApiOperation({ summary: 'Получить секрет для приложения-аутентификатора' })
  setup(@CurrentUser() user: JwtPayload, @Body() dto: TwoFactorSetupDto) {
    return this.twoFactor.setup(user.sub, user.tenantId, dto.password);
  }

  /** The recovery codes appear only in this response. */
  @Post('enable')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @ApiOperation({ summary: 'Включить двухфакторный вход, подтвердив код' })
  enable(@CurrentUser() user: JwtPayload, @Body() dto: TwoFactorCodeDto) {
    return this.twoFactor.enable(user.sub, user.tenantId, user.sid as string, dto.code);
  }

  @Post('disable')
  @HttpCode(HttpStatus.NO_CONTENT)
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @ApiOperation({ summary: 'Отключить двухфакторный вход: нужен код' })
  disable(@CurrentUser() user: JwtPayload, @Body() dto: TwoFactorCodeDto) {
    return this.twoFactor.disable(user.sub, user.tenantId, dto.code);
  }
}
