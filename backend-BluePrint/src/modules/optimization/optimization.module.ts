import { Module } from '@nestjs/common';
import { TasksModule } from '../tasks/tasks.module';
import { CommandScopeService } from '../../shared/tenant/command-scope.service';
import { DispatchService } from './application/services/dispatch.service';
import { EmployeeCardService } from './application/services/employee-card.service';
import { DemandHistoryService } from './application/services/demand-history.service';
import { LoadingService } from './application/services/loading.service';
import { ReplenishmentService } from './application/services/replenishment.service';
import { ReplenishmentScheduler } from './application/services/replenishment-scheduler';
import { VehiclesService } from './application/services/vehicles.service';
import { SlottingService } from './application/services/slotting.service';
import { WorkforceService } from './application/services/workforce.service';
import { OptimizationController } from './interface/controllers/optimization.controller';
import { WorkforceController } from './interface/controllers/workforce.controller';

@Module({
  imports: [TasksModule],
  controllers: [OptimizationController, WorkforceController],
  providers: [
    CommandScopeService,
    DemandHistoryService,
    ReplenishmentService,
    ReplenishmentScheduler,
    SlottingService,
    WorkforceService,
    DispatchService,
    EmployeeCardService,
    LoadingService,
    VehiclesService,
  ],
  exports: [ReplenishmentService, SlottingService, WorkforceService, LoadingService],
})
export class OptimizationModule {}
