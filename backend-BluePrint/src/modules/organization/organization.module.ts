import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InventoryModule } from '../inventory/inventory.module';
import { MicroStockService } from './application/micro-stock.service';
import { MicroZonesService } from './application/micro-zones.service';
import { MicroAnalysisService } from './application/micro-analysis.service';
import { MicroController } from './interface/micro.controller';
import {
  DefaultStorageService,
  DEFAULT_STORAGE_STORE,
} from './application/default-storage.service';
import { ORGANIZATION_CLOCK, OrganizationService } from './application/organization.service';
import { OrganizationProfile } from './domain/organization-profile.entity';
import { TypeOrmDefaultStorageStore } from './infrastructure/typeorm-default-storage.store';
import { OrganizationController } from './interface/organization.controller';
import { ProvisioningService } from './application/provisioning.service';
import { SubscriptionAdminService } from './application/subscription-admin.service';
import { LICENSE_KEYS, LicenseService } from './application/license.service';
import { LICENSE_PUBLIC_KEYS } from './domain/license-keys';
import { PlatformAdminsService } from './application/platform-admins.service';
import { InvitationController, PlatformController } from './interface/platform.controller';
import { PlatformAdminGuard } from './interface/platform-admin.guard';

@Module({
  imports: [TypeOrmModule.forFeature([OrganizationProfile]), InventoryModule],
  controllers: [OrganizationController, MicroController, PlatformController, InvitationController],
  providers: [
    OrganizationService,
    MicroStockService,
    MicroZonesService,
    MicroAnalysisService,
    ProvisioningService,
    SubscriptionAdminService,
    LicenseService,
    { provide: LICENSE_KEYS, useValue: LICENSE_PUBLIC_KEYS },
    PlatformAdminsService,
    PlatformAdminGuard,
    DefaultStorageService,
    { provide: DEFAULT_STORAGE_STORE, useClass: TypeOrmDefaultStorageStore },
    { provide: ORGANIZATION_CLOCK, useValue: () => new Date() },
  ],
  exports: [OrganizationService, DefaultStorageService],
})
export class OrganizationModule {}
