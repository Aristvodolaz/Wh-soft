import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, JwtPayload } from '../../../shared/decorators/current-user.decorator';
import { Public } from '../../../shared/decorators/public.decorator';
import { LicenseService } from '../application/license.service';
import { PlatformAdminsService } from '../application/platform-admins.service';
import { ProvisioningService } from '../application/provisioning.service';
import { SubscriptionAdminService } from '../application/subscription-admin.service';
import { SubscriptionStatus } from '../domain/subscription-state';
import {
  ALL_PLATFORM_PERMISSIONS,
  hasPlatformPermission,
  PlatformPermission,
} from '../domain/platform-permissions';
import {
  AcceptInvitationDto,
  ActivateLicenseDto,
  ActivateOrganizationDto,
  AssignPlanDto,
  ChangeSubscriptionDto,
  ChangeTimeZoneDto,
  ExtendTrialDto,
  ResumeSubscriptionDto,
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
    private readonly subscriptions: SubscriptionAdminService,
    private readonly licenses: LicenseService,
  ) {}

  /** The caller's platform role and its permissions. Any active platform grant may read it. */
  @Get('me')
  me(@Req() req: { platformRole: string }) {
    return {
      role: req.platformRole,
      permissions: ALL_PLATFORM_PERMISSIONS.filter((p) =>
        hasPlatformPermission(req.platformRole, p),
      ),
    };
  }

  @Get('organizations')
  @RequirePlatformPermission(PlatformPermission.ORGANIZATIONS_VIEW)
  listOrganizations(@Query() query: ListOrganizationsQueryDto) {
    return this.provisioning.listOrganizations(query);
  }

  @Get('organizations/:id')
  @RequirePlatformPermission(PlatformPermission.ORGANIZATIONS_VIEW)
  organization(@Param('id', ParseUUIDPipe) id: string) {
    return this.subscriptions.card(id);
  }

  /** Subscription and trial actions of this organisation, newest first. */
  @Get('organizations/:id/history')
  @RequirePlatformPermission(PlatformPermission.SUBSCRIPTIONS_VIEW)
  history(@Param('id', ParseUUIDPipe) id: string) {
    return this.subscriptions.history(id);
  }

  @Post('organizations/:id/subscription/status')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermission(PlatformPermission.SUBSCRIPTIONS_MANAGE)
  changeSubscription(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeSubscriptionDto,
  ) {
    return this.subscriptions.changeStatus(
      actor.sub,
      id,
      dto.status as SubscriptionStatus,
      dto.reason,
      dto.idempotencyKey,
    );
  }

  @Post('organizations/:id/subscription/plan')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermission(PlatformPermission.SUBSCRIPTIONS_MANAGE)
  assignPlan(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignPlanDto,
  ) {
    return this.subscriptions.assignPlan(actor.sub, id, {
      plan: dto.plan,
      modules: dto.modules,
      reason: dto.reason,
      key: dto.idempotencyKey,
    });
  }

  @Get('organizations/:id/license')
  @RequirePlatformPermission(PlatformPermission.SUBSCRIPTIONS_VIEW)
  license(@Param('id', ParseUUIDPipe) id: string) {
    return this.licenses.status(id);
  }

  /** Installs or renews the signed licence. A repeat of the same licence changes nothing. */
  @Post('organizations/:id/license')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermission(PlatformPermission.SUBSCRIPTIONS_MANAGE)
  activateLicense(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ActivateLicenseDto,
  ) {
    return this.licenses.activate(actor.sub, id, dto.license, dto.reason);
  }

  @Post('organizations/:id/subscription/resume')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermission(PlatformPermission.SUBSCRIPTIONS_MANAGE)
  resumeSubscription(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResumeSubscriptionDto,
  ) {
    return this.subscriptions.resume(actor.sub, id, dto.reason, dto.idempotencyKey);
  }

  @Post('organizations/:id/trial/extend')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermission(PlatformPermission.TRIALS_MANAGE)
  extendTrial(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ExtendTrialDto,
  ) {
    return this.subscriptions.extendTrial(actor.sub, id, {
      preset: dto.preset,
      until: dto.until,
      reason: dto.reason,
      key: dto.idempotencyKey,
    });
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

  @Post('organizations/:id/time-zone')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermission(PlatformPermission.ORGANIZATIONS_EDIT)
  changeTimeZone(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeTimeZoneDto,
  ) {
    return this.subscriptions.changeTimeZone(
      actor.sub,
      id,
      dto.timeZone,
      dto.reason,
      dto.idempotencyKey,
    );
  }

  @Post('organizations/:id/suspend')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermission(PlatformPermission.ORGANIZATIONS_SUSPEND)
  async suspend(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
  ) {
    await this.provisioning.suspendOrganization(actor.sub, id, dto.reason);
    return { suspended: true };
  }

  @Post('organizations/:id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequirePlatformPermission(PlatformPermission.ORGANIZATIONS_REACTIVATE)
  async reactivate(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
  ) {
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
  reissueInvitation(
    @CurrentUser() actor: JwtPayload,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReasonDto,
  ) {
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
    return this.provisioning
      .revokeInvitation(actor.sub, id, dto.reason)
      .then(() => ({ revoked: true }));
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
