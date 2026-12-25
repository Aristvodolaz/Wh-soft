import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Capability, OperationalProfile } from '../domain/capability.model';
import { SubscriptionStatus } from '../domain/subscription-state';
import { trialWindow } from '../domain/trial-calendar';
import { buildCapabilityView, CapabilityView } from '../domain/capability-view';
import { OrganizationProfile } from '../domain/organization-profile.entity';
import { DefaultStorage, DefaultStorageService } from './default-storage.service';

export const ORGANIZATION_CLOCK = Symbol('ORGANIZATION_CLOCK');
export type Clock = () => Date;

@Injectable()
export class OrganizationService {
  constructor(
    @InjectRepository(OrganizationProfile)
    private readonly profiles: Repository<OrganizationProfile>,
    @Inject(ORGANIZATION_CLOCK) private readonly now: Clock,
    private readonly defaultStorage: DefaultStorageService,
  ) {}

  /** tenantId must come from the verified token, never from the request. */
  async getCapabilities(tenantId: string): Promise<CapabilityView> {
    const profile = await this.load(tenantId);
    return buildCapabilityView(profile, this.now());
  }

  async assertCapability(tenantId: string, capability: Capability): Promise<void> {
    const view = await this.getCapabilities(tenantId);
    if (!view.capabilities.includes(capability)) {
      throw new ForbiddenException(`Capability ${capability} is not available`);
    }
  }

  /**
   * Default storage for the simplified MICRO operations. Access is decided by capability before
   * this is called, not by the profile name, so any profile with the capability gets storage.
   */
  async provisionDefaultStorage(tenantId: string): Promise<DefaultStorage> {
    await this.load(tenantId);
    return this.defaultStorage.ensureForTenant(tenantId);
  }

  /**
   * Internal onboarding for a new MICRO organisation (no HTTP route; the creation flow calls it).
   * Sets the profile, starts the 30-day trial once, and provisions default storage.
   * Safe to repeat: an existing trial is never restarted.
   */
  async onboardMicro(tenantId: string): Promise<DefaultStorage> {
    const profile = await this.load(tenantId);
    profile.operationalProfile = OperationalProfile.MICRO;
    if (!profile.trialStartedAt) {
      const window = trialWindow(this.now());
      profile.subscriptionStatus = SubscriptionStatus.TRIAL;
      profile.trialStartedAt = window.trialStartedAt;
      profile.trialEndsAt = window.trialEndsAt;
    }
    await this.profiles.save(profile);
    return this.defaultStorage.ensureForTenant(tenantId);
  }

  private async load(tenantId: string): Promise<OrganizationProfile> {
    const profile = await this.profiles.findOne({ where: { id: tenantId } });
    if (!profile) throw new NotFoundException('Organisation not found');
    return profile;
  }
}
