import { Body, Controller, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { CurrentUser, JwtPayload } from '../../../shared/decorators/current-user.decorator';
import { Public } from '../../../shared/decorators/public.decorator';
import { ProvisioningService } from '../application/provisioning.service';
import {
  AcceptInvitationDto,
  ActivateOrganizationDto,
  CreateOrganizationDto,
  InviteAdministratorDto,
  RevokeInvitationDto,
} from './platform.dto';
import { PlatformAdminGuard } from './platform-admin.guard';

/** Platform administration. Only platform administrators reach these routes. */
@UseGuards(AuthGuard('jwt'), PlatformAdminGuard)
@Controller('platform')
export class PlatformController {
  constructor(private readonly provisioning: ProvisioningService) {}

  @Post('organizations')
  createOrganization(@CurrentUser() actor: JwtPayload, @Body() dto: CreateOrganizationDto) {
    return this.provisioning.createOrganization(actor.sub, dto);
  }

  @Post('organizations/:id/activate')
  @HttpCode(HttpStatus.OK)
  activate(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ActivateOrganizationDto,
  ) {
    return this.provisioning.activateOrganization(actor.sub, id, dto.timeZone ?? 'UTC');
  }

  /** The raw token appears only in this response. Do not cache or log it. */
  @Post('organizations/:id/invitations')
  @Header('Cache-Control', 'no-store')
  inviteAdministrator(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: InviteAdministratorDto,
  ) {
    return this.provisioning.inviteAdministrator(actor.sub, id, dto);
  }

  @Post('invitations/:id/revoke')
  @HttpCode(HttpStatus.OK)
  revokeInvitation(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RevokeInvitationDto,
  ) {
    return this.provisioning.revokeInvitation(actor.sub, id, dto.reason).then(() => ({ revoked: true }));
  }
}

/** Public only in the sense of not needing a session: the token is the credential. */
@Controller('auth/invitations')
export class InvitationController {
  constructor(private readonly provisioning: ProvisioningService) {}

  @Public()
  @Post('accept')
  @HttpCode(HttpStatus.CREATED)
  accept(@Body() dto: AcceptInvitationDto) {
    return this.provisioning.acceptInvitation(dto.token, dto.password);
  }
}
