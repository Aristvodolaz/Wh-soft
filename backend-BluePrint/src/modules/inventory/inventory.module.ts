import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Cell } from '../warehouse/domain/entities/cell.entity';
import { Batch } from './domain/entities/batch.entity';
import { InventoryItem } from './domain/entities/inventory-item.entity';
import { InventoryMovement } from './domain/entities/inventory-movement.entity';
import { Product } from './domain/entities/product.entity';

import { BatchRepository } from './infrastructure/repositories/batch.repository';
import { InventoryItemRepository } from './infrastructure/repositories/inventory-item.repository';
import { InventoryMovementRepository } from './infrastructure/repositories/inventory-movement.repository';
import { ProductRepository } from './infrastructure/repositories/product.repository';

import { InventoryService } from './application/services/inventory.service';
import { StockCountService } from './application/services/stock-count.service';
import { InventoryController } from './interface/controllers/inventory.controller';
import { StockCountController } from './interface/controllers/stock-count.controller';
import { EventBusModule } from '../../infrastructure/event-bus/event-bus.module';
import { CommandScopeService } from '../../shared/tenant/command-scope.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Product, InventoryItem, Batch, InventoryMovement, Cell]),
    EventBusModule,
  ],
  controllers: [InventoryController, StockCountController],
  providers: [
    InventoryService,
    StockCountService,
    CommandScopeService,
    ProductRepository,
    InventoryItemRepository,
    BatchRepository,
    InventoryMovementRepository,
  ],
  exports: [
    InventoryService,
    ProductRepository,
    InventoryItemRepository,
    BatchRepository,
    InventoryMovementRepository,
  ],
})
export class InventoryModule {}
