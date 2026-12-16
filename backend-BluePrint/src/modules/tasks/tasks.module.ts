import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';

import { Task } from './domain/entities/task.entity';
import { TaskRepository } from './infrastructure/repositories/task.repository';
import { TasksService } from './application/services/tasks.service';
import { TasksController } from './interface/controllers/tasks.controller';
import { EventBusModule } from '../../infrastructure/event-bus/event-bus.module';
import { AuthModule } from '../auth/auth.module';
import { CommandScopeService } from '../../shared/tenant/command-scope.service';

@Module({
  imports: [TypeOrmModule.forFeature([Task]), EventBusModule, AuthModule],
  controllers: [TasksController],
  providers: [TasksService, CommandScopeService, TaskRepository],
  exports: [TasksService, TaskRepository],
})
export class TasksModule {}
