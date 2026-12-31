import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DataSource, QueryRunner } from 'typeorm';
import { runAsSystem, runAsTenant } from '../../../../shared/database/tenant-context';
import { ReplenishmentService } from './replenishment.service';
import { allowedModules, PlanModule } from '../../../organization/domain/plan';
import {
  clientAccess,
  effectiveSubscriptionStatus,
} from '../../../organization/domain/subscription-state';

export interface ReplenishmentAutoConfig {
  enabled: boolean;
  intervalMs: number;
}

/** Off unless REPLENISHMENT_AUTO_ENABLED=1; interval defaults to 15 minutes. */
export function replenishmentAutoConfig(
  env: NodeJS.ProcessEnv = process.env,
): ReplenishmentAutoConfig {
  const n = Number(env.REPLENISHMENT_AUTO_INTERVAL_MS);
  return {
    enabled: env.REPLENISHMENT_AUTO_ENABLED === '1' || env.REPLENISHMENT_AUTO_ENABLED === 'true',
    intervalMs: Number.isFinite(n) && n >= 60_000 ? n : 15 * 60_000,
  };
}

/** Same key on every replica: one instance creates replenishment tasks per tick. */
export const REPLENISHMENT_AUTO_LOCK = 'inventum.replenishment_auto';

/**
 * Periodically runs predictive replenishment for every active warehouse.
 * generateTasks is idempotent per SKU (skips open REPLENISH tasks under a warehouse lock), so a missed or repeated tick is safe.
 * A session advisory lock stops two replicas from running the same tick; a failing warehouse is logged and skipped.
 */
@Injectable()
export class ReplenishmentScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ReplenishmentScheduler.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private stopped = true;

  private readonly config: ReplenishmentAutoConfig = replenishmentAutoConfig();

  constructor(
    private readonly dataSource: DataSource,
    private readonly replenishment: ReplenishmentService,
  ) {}

  onModuleInit(): void {
    if (!this.config.enabled) return;
    this.stopped = false;
    this.schedule();
    this.logger.log(`automatic replenishment every ${this.config.intervalMs} ms`);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.running?.catch(() => undefined);
  }

  /** Runs one pass. Returns the number of tasks created, or null when another replica holds the lock. */
  tick(): Promise<number | null> {
    // Row-level security shows no warehouses without a context; each warehouse then runs as its organisation.
    return runAsSystem(() => this.runLocked());
  }

  private async runLocked(): Promise<number | null> {
    const runner = this.dataSource.createQueryRunner();
    await runner.connect();
    try {
      const [lock] = await runner.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [
        REPLENISHMENT_AUTO_LOCK,
      ]);
      if (!lock?.ok) return null;
      try {
        return await this.runForAllWarehouses(runner);
      } finally {
        await runner.query('SELECT pg_advisory_unlock(hashtext($1))', [REPLENISHMENT_AUTO_LOCK]);
      }
    } finally {
      await runner.release();
    }
  }

  private async runForAllWarehouses(runner: QueryRunner): Promise<number> {
    // Creating tasks is a write: only tenants with write access (same rule as SubscriptionGuard).
    const rows: {
      tenant_id: string;
      id: string;
      subscription_status: string;
      trial_ends_at: Date | null;
      license_ends_at: Date | null;
      is_active: boolean;
      activated_at: Date | null;
      plan_modules: string[] | null;
    }[] = await runner.query(
      `SELECT w.tenant_id, w.id, t.subscription_status, t.trial_ends_at, t.license_ends_at, t.is_active, t.activated_at, t.plan_modules
       FROM warehouses w JOIN tenants t ON t.id = w.tenant_id
       WHERE w.is_active = true`,
    );
    let created = 0;
    for (const row of rows) {
      const status = effectiveSubscriptionStatus({
        subscriptionStatus: row.subscription_status,
        trialEndsAt: row.trial_ends_at,
        licenseEndsAt: row.license_ends_at,
        isActive: row.is_active,
        activatedAt: row.activated_at,
      });
      if (clientAccess(status) !== 'WRITE') continue;
      if (!allowedModules(row.plan_modules, status).includes(PlanModule.REPLENISHMENT)) continue;
      try {
        const result = await runAsTenant(row.tenant_id, () =>
          this.replenishment.generateTasks(row.tenant_id, row.id),
        );
        created += result.created;
      } catch (err) {
        this.logger.warn(`replenishment failed for warehouse ${row.id}: ${(err as Error).message}`);
      }
    }
    return created;
  }

  private schedule(delayMs = this.config.intervalMs): void {
    if (this.stopped) return;
    this.timer = setTimeout(() => {
      this.running = this.tick()
        .then(() => undefined)
        .catch((err: Error) =>
          this.logger.error(`automatic replenishment tick failed: ${err.message}`),
        )
        .finally(() => {
          this.running = null;
          this.schedule();
        });
    }, delayMs);
  }
}
