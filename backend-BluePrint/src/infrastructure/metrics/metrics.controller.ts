import { Controller, Get, Header, UseGuards, VERSION_NEUTRAL } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from '../../shared/decorators/public.decorator';
import { MetricsService } from './metrics.service';
import { MetricsTokenGuard } from './metrics-token.guard';

/**
 * Exposes GET /api/metrics in Prometheus text exposition format.
 *
 * Excluded from Swagger docs. Scraped by Prometheus / VictoriaMetrics / Grafana Agent.
 * `@Public()` only skips the user JWT guard, because a scraper has no user token.
 * The route is still closed: MetricsTokenGuard requires METRICS_TOKEN and refuses everything when it is unset.
 */
@ApiExcludeController()
@Controller({ path: 'metrics', version: VERSION_NEUTRAL })
export class MetricsController {
  constructor(private readonly metricsService: MetricsService) {}

  @Get()
  @Public()
  @UseGuards(MetricsTokenGuard)
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  scrape(): string {
    return this.metricsService.renderText();
  }
}
