import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Capability, OperationalProfile } from '../domain/capability.model';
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

  /** Default storage is provisioned only for MICRO. Other profiles return null and change nothing. */
  async provisionDefaultStorage(tenantId: string): Promise<DefaultStorage | null> {
    const profile = await this.load(tenantId);
    if (profile.operationalProfile !== OperationalProfile.MICRO) return null;
    return this.defaultStorage.ensureForTenant(tenantId);
  }

  private async load(tenantId: string): Promise<OrganizationProfile> {
    const profile = await this.profiles.findOne({ where: { id: tenantId } });
    if (!profile) throw new NotFoundException('Organisation not found');
    return profile;
  }
}
