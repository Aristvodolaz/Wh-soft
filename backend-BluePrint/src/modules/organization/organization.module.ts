import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { InventoryModule } from '../inventory/inventory.module';
import { MicroStockService } from './application/micro-stock.service';
import { MicroController } from './interface/micro.controller';
import { DefaultStorageService, DEFAULT_STORAGE_STORE } from './application/default-storage.service';
import { ORGANIZATION_CLOCK, OrganizationService } from './application/organization.service';
import { OrganizationProfile } from './domain/organization-profile.entity';
import { TypeOrmDefaultStorageStore } from './infrastructure/typeorm-default-storage.store';
import { OrganizationController } from './interface/organization.controller';

@Module({
  imports: [TypeOrmModule.forFeature([OrganizationProfile]), InventoryModule],
  controllers: [OrganizationController, MicroController],
  providers: [
    OrganizationService,
    MicroStockService,
    DefaultStorageService,
    { provide: DEFAULT_STORAGE_STORE, useClass: TypeOrmDefaultStorageStore },
    { provide: ORGANIZATION_CLOCK, useValue: () => new Date() },
  ],
  exports: [OrganizationService, DefaultStorageService],
})
export class OrganizationModule {}
