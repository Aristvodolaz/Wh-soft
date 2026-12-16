import {
  Controller,
  Get,
  Logger,
  ServiceUnavailableException,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  HealthCheckService,
  HealthIndicatorFunction,
  MemoryHealthIndicator,
  TypeOrmHealthIndicator,
} from '@nestjs/terminus';
import { RedisHealthIndicator } from '../infrastructure/redis/redis-health.indicator';
import { Public } from '../shared/decorators/public.decorator';

@ApiTags('health')
@Controller({ path: 'health', version: VERSION_NEUTRAL })
export class HealthController {
  private readonly logger = new Logger(HealthController.name);

  constructor(
    private health: HealthCheckService,
    private db: TypeOrmHealthIndicator,
    private memory: MemoryHealthIndicator,
    private redisHealth: RedisHealthIndicator,
  ) {}

  @Get('live')
  @Public()
  @ApiOperation({ summary: 'Liveness: the process is up and does not check dependencies' })
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  @Public()
  @ApiOperation({ summary: 'Readiness: database and redis are reachable' })
  ready() {
    return this.minimal([
      () => this.db.pingCheck('database'),
      () => this.redisHealth.isHealthy('redis'),
    ]);
  }

  @Get()
  @Public()
  @ApiOperation({ summary: 'Проверка состояния (Liveness & Readiness)' })
  check() {
    return this.minimal([
      () => this.db.pingCheck('database'),
      () => this.redisHealth.isHealthy('redis'),
      () => this.memory.checkHeap('memory_heap', 512 * 1024 * 1024),
    ]);
  }

  /** Public responses carry only the status. Dependency detail is logged, never returned. */
  private async minimal(checks: HealthIndicatorFunction[]): Promise<{ status: 'ok' }> {
    try {
      await this.health.check(checks);
      return { status: 'ok' };
    } catch (error) {
      if (error instanceof ServiceUnavailableException) {
        this.logger.warn(JSON.stringify(error.getResponse()));
        throw new ServiceUnavailableException({ status: 'error' });
      }
      throw error;
    }
  }
}
