import { Module } from '@nestjs/common';
import { AnalyticsService } from './application/services/analytics.service';
import { ReportsService } from './application/services/reports.service';
import { AnalyticsController } from './interface/controllers/analytics.controller';

@Module({
  controllers: [AnalyticsController],
  providers: [AnalyticsService, ReportsService],
  exports: [AnalyticsService],
})
export class AnalyticsModule {}
