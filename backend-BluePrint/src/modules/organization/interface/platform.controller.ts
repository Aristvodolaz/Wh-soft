import { Body, Controller, Get, Header, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, JwtPayload } from '../../../shared/decorators/current-user.decorator';
import { Public } from '../../../shared/decorators/public.decorator';
import { PlatformAdminsService } from '../application/platform-admins.service';
import { ProvisioningService } from '../application/provisioning.service';
import { ALL_PLATFORM_PERMISSIONS, hasPlatformPermission, PlatformPermission } from '../domain/platform-permissions';
import {
  AcceptInvitationDto,
  ActivateOrganizationDto,
  CreateOrganizationDto,
  GrantPlatformRoleDto,
  InviteAdministratorDto,
  ListOrganizationsQueryDto,
  ReasonDto,
} from './platform.dto';
import { PlatformAdminGuard, RequirePlatformPermission } from './platform-admin.guard';

/** Platform administration. Each route names the platform permission it needs. */
@UseGuards(AuthGuard('jwt'), PlatformAdminGuard)
@Controller('platform')
export class PlatformController {
  constructor(
    private readonly provisioning: ProvisioningService,
    private readonly platformAdmins: PlatformAdminsService,
  ) {}

  /** The caller's platform role and its permissions. Any active platform grant may read it. */
  @Get('me')
  me(@Req() req: { platformRole: string }) {
    return {
      role: req.platformRole,
      permissions: ALL_PLATFORM_PERMISSIONS.filter((p) => hasPlatformPermission(req.platformRole, p)),
    };
  }

  @Get('organizations')
  @RequirePlatformPermission(PlatformPermission.ORGANIZATIONS_VIEW)
  listOrganizations(@Query() query: ListOrganizationsQueryDto) {
    return this.provisioning.listOrganizations(query);
  }

  @Post('organizations')
  @RequirePlatformPermission(PlatformPermission.ORGANIZATIONS_CREATE)
  createOrganization(@CurrentUser() actor: JwtPayload, @Body() dto: CreateOrganizationDto) {
    return this.provisioning.createOrganization(actor.sub, dto);
  }

  @Post('organizations/:id/activate')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermission(PlatformPermission.ORGANIZATIONS_ACTIVATE)
  activate(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ActivateOrganizationDto,
  ) {
    return this.provisioning.activateOrganization(actor.sub, id, dto.timeZone ?? 'UTC');
  }

  @Post('organizations/:id/suspend')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermission(PlatformPermission.ORGANIZATIONS_SUSPEND)
  async suspend(@CurrentUser() actor: JwtPayload, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    await this.provisioning.suspendOrganization(actor.sub, id, dto.reason);
    return { suspended: true };
  }

  @Post('organizations/:id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermission(PlatformPermission.ORGANIZATIONS_REACTIVATE)
  async reactivate(@CurrentUser() actor: JwtPayload, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    await this.provisioning.reactivateOrganization(actor.sub, id, dto.reason);
    return { reactivated: true };
  }

  /** The raw token appears only in this response. Do not cache or log it. */
  @Post('organizations/:id/invitations')
  @Header('Cache-Control', 'no-store')
  @RequirePlatformPermission(PlatformPermission.INVITATIONS_CREATE)
  inviteAdministrator(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: InviteAdministratorDto,
  ) {
    return this.provisioning.inviteAdministrator(actor.sub, id, dto);
  }

  /** Returns a new token once, and invalidates the previous one. */
  @Post('invitations/:id/reissue')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @RequirePlatformPermission(PlatformPermission.INVITATIONS_CREATE)
  reissueInvitation(@CurrentUser() actor: JwtPayload, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReasonDto) {
    return this.provisioning.reissueInvitation(actor.sub, id, dto.reason);
  }

  @Post('invitations/:id/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermission(PlatformPermission.INVITATIONS_REVOKE)
  revokeInvitation(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
  ) {
    return this.provisioning.revokeInvitation(actor.sub, id, dto.reason).then(() => ({ revoked: true }));
  }

  @Post('administrators')
  @RequirePlatformPermission(PlatformPermission.PLATFORM_ADMINS_MANAGE)
  async grantPlatformRole(@CurrentUser() actor: JwtPayload, @Body() dto: GrantPlatformRoleDto) {
    await this.platformAdmins.grant(actor.sub, dto.userId, dto.role, dto.reason);
    return { granted: true };
  }

  @Post('administrators/:userId/revoke')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermission(PlatformPermission.PLATFORM_ADMINS_MANAGE)
  async revokePlatformRole(
    @CurrentUser() actor: JwtPayload,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: ReasonDto,
  ) {
    await this.platformAdmins.revoke(actor.sub, userId, dto.reason);
    return { revoked: true };
  }
}

/** Public only in the sense of not needing a session: the token is the credential. */
@Controller('auth/invitations')
export class InvitationController {
  constructor(private readonly provisioning: ProvisioningService) {}

  @Public()
  @Post('accept')
  @HttpCode(HttpStatus.CREATED)
  // Stricter than the global limit: a token guess must not be attempted at scale.
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  accept(@Body() dto: AcceptInvitationDto) {
    return this.provisioning.acceptInvitation(dto.token, dto.password);
  }
}
