import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { runAsSystem } from '../../shared/database/tenant-context';
import { MetricsService } from '../metrics/metrics.service';
import {
  purgeExpiredLedger,
  recoverExpiredLeases,
} from '../../modules/sync/application/services/sync-ledger';
import { EventBusService } from './event-bus.service';
import {
  EventCursor,
  EventRecipient,
  latestCursor,
  relayOnce,
  Sql,
  WireEvent,
} from './event-outbox';

export type RelayClient = EventRecipient & { emit: (event: string, payload: WireEvent) => void };

export interface WorkerConfig {
  enabled: boolean;
  intervalMs: number;
  maintenanceMs: number;
  batch: number;
  maxBackoffMs: number;
}

/** Off by default under NODE_ENV=test; OUTBOX_WORKER_ENABLED=1/0 overrides. */
export function workerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const flag = env.OUTBOX_WORKER_ENABLED;
  const num = (value: string | undefined, fallback: number) => {
    const n = Number(value);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    enabled:
      flag === undefined || flag === '' ? env.NODE_ENV !== 'test' : flag === '1' || flag === 'true',
    intervalMs: num(env.OUTBOX_WORKER_INTERVAL_MS, 1000),
    maintenanceMs: num(env.SYNC_LEDGER_MAINTENANCE_MS, 300_000),
    batch: Math.min(num(env.OUTBOX_WORKER_BATCH, 100), 1000),
    maxBackoffMs: 60_000,
  };
}

/** Same key on every replica: only one instance runs ledger maintenance at a time. */
export const LEDGER_MAINTENANCE_LOCK = 'inventum.sync_ledger_maintenance';

/**
 * Background loop:
 * - outbox relay: per replica by design (each replica delivers to its own sockets from its own cursor);
 * - ledger maintenance: cross-tenant, guarded by a transaction-scoped advisory lock so one replica runs it.
 * One tick at a time (setTimeout chain), exponential backoff on errors, graceful stop.
 */
@Injectable()
export class OutboxWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(OutboxWorker.name);
  private readonly config: WorkerConfig;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = true;
  private failures = 0;
  private cursor: EventCursor | null = null;
  private nextMaintenance = 0;
  private clients: (() => Iterable<RelayClient>) | null = null;

  constructor(
    @Optional() @Inject(DataSource) private readonly dataSource?: DataSource,
    @Optional() private readonly bus?: EventBusService,
    @Optional() private readonly metrics?: MetricsService,
    @Optional() @Inject('OUTBOX_WORKER_CONFIG') config?: WorkerConfig,
  ) {
    this.config = config ?? workerConfig();
  }

  /** The socket gateway hands over its live connections; without it the relay stays idle. */
  attachClients(source: () => Iterable<RelayClient>): void {
    this.clients = source;
  }

  onModuleInit(): void {
    if (!this.config.enabled || !this.dataSource) return;
    this.stopped = false;
    this.schedule(this.config.intervalMs);
    this.logger.log(`outbox worker started (every ${this.config.intervalMs} ms)`);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.running;
  }

  private schedule(delay: number): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.running = this.tick().finally(() => {
        this.running = null;
      });
    }, delay);
    this.timer.unref?.();
  }

  /** One pass. Public for tests. */
  async tick(): Promise<void> {
    try {
      await runAsSystem(() => this.relay());
      if (Date.now() >= this.nextMaintenance) {
        await runAsSystem(() => this.maintain());
        this.nextMaintenance = Date.now() + this.config.maintenanceMs;
      }
      this.failures = 0;
      this.schedule(this.config.intervalMs);
    } catch (error) {
      this.failures += 1;
      this.metrics?.increment('outbox_worker_errors_total');
      const delay = Math.min(this.config.intervalMs * 2 ** this.failures, this.config.maxBackoffMs);
      this.logger.warn(
        `outbox worker tick failed (retry in ${delay} ms): ${(error as Error).message}`,
      );
      this.schedule(delay);
    }
  }

  private async relay(): Promise<void> {
    if (!this.clients || !this.dataSource) return;
    const sql = sqlOf(this.dataSource);
    if (!this.cursor) this.cursor = await latestCursor(sql);
    const before = this.cursor;
    this.cursor = await relayOnce(sql, this.clients(), before, {
      limit: this.config.batch,
      skip: (id) => this.bus?.publishedHere(id) ?? false,
    });
    if (this.cursor !== before) this.metrics?.increment('outbox_relay_batches_total');
  }

  private async maintain(): Promise<void> {
    if (!this.dataSource) return;
    await this.dataSource.transaction(async (manager) => {
      const sql = sqlOf(manager);
      const [lock] = (await sql.query(`SELECT pg_try_advisory_xact_lock(hashtext($1)) AS ok`, [
        LEDGER_MAINTENANCE_LOCK,
      ])) as Array<{ ok: boolean }>;
      if (!lock?.ok) return;
      const expired = await recoverExpiredLeases(sql);
      const purged = await purgeExpiredLedger(sql, new Date(), this.config.batch * 10);
      this.metrics?.set('sync_ledger_expired_leases', {}, expired);
      if (purged) this.metrics?.increment('sync_ledger_purged_total', {}, purged);
    });
  }
}

function sqlOf(runner: { query: (text: string, params?: unknown[]) => Promise<unknown> }): Sql {
  return {
    query: async (text, params) => {
      const result = await runner.query(text, params);
      return Array.isArray(result) ? (result as unknown[]) : [];
    },
  };
}
