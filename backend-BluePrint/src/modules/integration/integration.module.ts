import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { ApiKeyGuard } from './api-key.guard';
import { IntegrationController, IntegrationKeysController } from './integration.controller';
import { IntegrationKeysService } from './integration-keys.service';
import { IntegrationService } from './integration.service';

@Module({
  imports: [OrdersModule],
  controllers: [IntegrationController, IntegrationKeysController],
  providers: [ApiKeyGuard, IntegrationKeysService, IntegrationService],
})
export class IntegrationModule {}
