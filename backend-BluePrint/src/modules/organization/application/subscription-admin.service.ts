import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { ASSIGNABLE_PLANS, AssignablePlan, PLAN_TERMS, PlanModule } from '../domain/plan';
import { extendedTrialEnd, TrialExtensionPreset } from '../domain/trial-calendar';
import {
  canTransition,
  effectiveSubscriptionStatus,
  isSubscriptionStatus,
  SubscriptionStatus,
} from '../domain/subscription-state';
import { AppException } from '../../../shared/exceptions/app.exception';
import { ORGANIZATION_CLOCK, Clock } from './organization.service';
import { writePlatformAudit } from './platform-audit';

export interface SubscriptionResult {
  /** False when the request was a repeat: nothing was written. */
  changed: boolean;
  subscriptionStatus: string;
  effectiveSubscriptionStatus: string;
  trialEndsAt: Date | null;
}

/** Audit operations this service writes. The history endpoint reads exactly these. */
export const SUBSCRIPTION_OPERATIONS = [
  'SUBSCRIPTION_STATUS_CHANGED',
  'SUBSCRIPTION_RESUMED',
  'TRIAL_EXTENDED',
  'ORGANIZATION_ACTIVATED',
  'PLAN_ASSIGNED',
  'LICENSE_ACTIVATED',
  'LICENSE_RENEWED',
  'LICENSE_EXPIRED',
  'LICENSE_INVALID',
  'LICENSE_RESTORED',
  'TIME_ZONE_CHANGED',
] as const;

const MAX_TRIAL_HORIZON_MS = 5 * 365 * 86_400_000;

/**
 * Manual subscription management for the pilot (no payment system). The HTTP layer enforces the platform
 * permission. Each change locks the tenant row and writes its audit row (who, when, what, old/new, why)
 * in the same transaction. A repeated idempotencyKey, or a request that asks for the state already held,
 * writes nothing.
 */
@Injectable()
export class SubscriptionAdminService {
  constructor(
    private readonly dataSource: DataSource,
    @Inject(ORGANIZATION_CLOCK) private readonly now: Clock,
  ) {}

  async changeStatus(
    actorId: string,
    tenantId: string,
    target: SubscriptionStatus,
    reason: string,
    key?: string,
  ): Promise<SubscriptionResult> {
    return this.dataSource.transaction(async (m) => {
      const t = await this.lock(m, tenantId);
      const replay = await this.replay(m, tenantId, 'SUBSCRIPTION_STATUS_CHANGED', key, t);
      if (replay) return replay;
      const from = t.subscriptionStatus;
      if (from === target) return this.result(t, false);
      if (!isSubscriptionStatus(from) || !canTransition(from, target)) {
        throw new ConflictException(`subscription cannot change from ${from} to ${target}`);
      }
      if (target === SubscriptionStatus.ACTIVE) {
        // A lapsed licence is continued by a new one, a block set by hand is lifted by hand.
        const lapsed = from === SubscriptionStatus.EXPIRED;
        if (t.licenseId ? lapsed : licenseRequired()) throw needsLicense();
      }
      // Without a plan the organisation would have no limits after its trial.
      if (target === SubscriptionStatus.ACTIVE && t.trialEndsAt && !t.planAssignedAt) {
        throw new ConflictException('assign a plan before starting the commercial subscription');
      }
      await m.query(`UPDATE tenants SET subscription_status = $2 WHERE id = $1`, [
        tenantId,
        target,
      ]);
      await writePlatformAudit(
        m,
        actorId,
        tenantId,
        'SUBSCRIPTION_STATUS_CHANGED',
        { status: from },
        { status: target, ...(key ? { idempotencyKey: key } : {}) },
        reason,
      );
      return this.result({ ...t, subscriptionStatus: target }, true);
    });
  }

  /** Back to the status held before the last READ_ONLY/SUSPENDED (TRIAL or ACTIVE); TRIAL/ACTIVE by trial data when unknown. */
  async resume(
    actorId: string,
    tenantId: string,
    reason: string,
    key?: string,
  ): Promise<SubscriptionResult> {
    return this.dataSource.transaction(async (m) => {
      const t = await this.lock(m, tenantId);
      const replay = await this.replay(m, tenantId, 'SUBSCRIPTION_RESUMED', key, t);
      if (replay) return replay;
      if (
        t.subscriptionStatus === SubscriptionStatus.TRIAL ||
        t.subscriptionStatus === SubscriptionStatus.ACTIVE
      ) {
        return this.result(t, false);
      }
      if (
        t.subscriptionStatus !== SubscriptionStatus.READ_ONLY &&
        t.subscriptionStatus !== SubscriptionStatus.SUSPENDED
      ) {
        throw new ConflictException(`a ${t.subscriptionStatus} subscription cannot be resumed`);
      }
      if (!t.isActive) throw new ConflictException('organisation is blocked: reactivate it first');
      const [last] = await m.query(
        `SELECT previous_values->>'status' AS prev FROM platform_audit_log
          WHERE target_tenant_id = $1 AND operation IN ('SUBSCRIPTION_STATUS_CHANGED')
            AND new_values->>'status' IN ('READ_ONLY', 'SUSPENDED')
          ORDER BY id DESC LIMIT 1`,
        [tenantId],
      );
      const prev = last?.prev as string | undefined;
      const to =
        prev === SubscriptionStatus.TRIAL || prev === SubscriptionStatus.ACTIVE
          ? prev
          : t.trialEndsAt
            ? SubscriptionStatus.TRIAL
            : SubscriptionStatus.ACTIVE;
      await m.query(`UPDATE tenants SET subscription_status = $2 WHERE id = $1`, [tenantId, to]);
      await writePlatformAudit(
        m,
        actorId,
        tenantId,
        'SUBSCRIPTION_RESUMED',
        { status: t.subscriptionStatus },
        { status: to, ...(key ? { idempotencyKey: key } : {}) },
        reason,
      );
      return this.result({ ...t, subscriptionStatus: to }, true);
    });
  }

  async extendTrial(
    actorId: string,
    tenantId: string,
    input: { preset?: TrialExtensionPreset; until?: string; reason: string; key?: string },
  ): Promise<SubscriptionResult> {
    if (!!input.preset === !!input.until)
      throw new BadRequestException('give exactly one of preset or until');
    return this.dataSource.transaction(async (m) => {
      const t = await this.lock(m, tenantId);
      const replay = await this.replay(m, tenantId, 'TRIAL_EXTENDED', input.key, t);
      if (replay) return replay;
      if (t.licenseId || licenseRequired()) throw needsLicense();
      if (!t.activatedAt)
        throw new ConflictException('activate the organisation before extending its trial');
      // EXPIRED rows are accepted too: extending is how an expired trial is restored.
      if (
        t.subscriptionStatus !== SubscriptionStatus.TRIAL &&
        t.subscriptionStatus !== SubscriptionStatus.EXPIRED
      ) {
        throw new ConflictException(
          `the trial of a ${t.subscriptionStatus} subscription cannot be extended`,
        );
      }
      const now = this.now();
      let end: Date;
      if (input.preset) {
        end = extendedTrialEnd(now, t.trialEndsAt, input.preset, t.timeZone);
      } else {
        end = new Date(input.until as string);
        if (!(end.getTime() > now.getTime()))
          throw new BadRequestException('until must be in the future');
        if (t.trialEndsAt && end.getTime() <= t.trialEndsAt.getTime())
          throw new BadRequestException('until must be later than the current end of the trial');
        if (end.getTime() - now.getTime() > MAX_TRIAL_HORIZON_MS)
          throw new BadRequestException('until is more than 5 years ahead');
      }
      await m.query(
        `UPDATE tenants SET trial_ends_at = $2, subscription_status = 'TRIAL',
                trial_started_at = COALESCE(trial_started_at, $3)
          WHERE id = $1`,
        [tenantId, end, t.activatedAt],
      );
      await writePlatformAudit(
        m,
        actorId,
        tenantId,
        'TRIAL_EXTENDED',
        { status: t.subscriptionStatus, trialEndsAt: t.trialEndsAt?.toISOString() ?? null },
        {
          status: SubscriptionStatus.TRIAL,
          trialEndsAt: end.toISOString(),
          ...(input.preset ? { preset: input.preset } : {}),
          ...(input.key ? { idempotencyKey: input.key } : {}),
        },
        input.reason,
      );
      return this.result(
        { ...t, subscriptionStatus: SubscriptionStatus.TRIAL, trialEndsAt: end },
        true,
      );
    });
  }

  /**
   * Assigns the contract plan: user and warehouse limits and the optimisation modules. Refused when the
   * organisation already uses more than the plan allows, so nobody is cut off by the change.
   */
  async assignPlan(
    actorId: string,
    tenantId: string,
    input: { plan: AssignablePlan; modules?: PlanModule[]; reason: string; key?: string },
  ): Promise<SubscriptionResult> {
    if (!ASSIGNABLE_PLANS.includes(input.plan)) throw new BadRequestException('unknown plan');
    const terms = PLAN_TERMS[input.plan];
    const restricted = terms.maxModules < Object.keys(PlanModule).length;
    const modules = restricted ? [...new Set(input.modules ?? [])].sort() : null;
    if (modules && modules.length > terms.maxModules) {
      throw new BadRequestException(`the plan includes at most ${terms.maxModules} modules`);
    }
    return this.dataSource.transaction(async (m) => {
      const t = await this.lock(m, tenantId);
      const replay = await this.replay(m, tenantId, 'PLAN_ASSIGNED', input.key, t);
      if (replay) return replay;
      if (t.licenseId || licenseRequired()) throw needsLicense();
      const [used] = await m.query(
        `SELECT (SELECT count(*)::int FROM users WHERE tenant_id = $1 AND is_active) AS users,
                (SELECT count(*)::int FROM warehouses WHERE tenant_id = $1 AND is_active) AS warehouses`,
        [tenantId],
      );
      if (
        used.users > (terms.maxUsers ?? Infinity) ||
        used.warehouses > (terms.maxWarehouses ?? Infinity)
      ) {
        throw new ConflictException(
          `the organisation has ${used.users} active users and ${used.warehouses} warehouses, the plan allows ${terms.maxUsers} and ${terms.maxWarehouses}`,
        );
      }
      await m.query(
        `UPDATE tenants SET plan = $2, max_users = $3, max_warehouses = $4, plan_modules = $5::jsonb, plan_assigned_at = $6
          WHERE id = $1`,
        [
          tenantId,
          input.plan,
          terms.maxUsers,
          terms.maxWarehouses,
          modules && JSON.stringify(modules),
          this.now(),
        ],
      );
      await writePlatformAudit(
        m,
        actorId,
        tenantId,
        'PLAN_ASSIGNED',
        t.planAssignedAt ? { plan: t.plan, modules: t.planModules } : null,
        { plan: input.plan, modules, ...(input.key ? { idempotencyKey: input.key } : {}) },
        input.reason,
      );
      return this.result(t, true);
    });
  }

  /** Days in reports, forecasts and the dashboard follow this zone. Stored instants, the trial end too, stay. */
  async changeTimeZone(
    actorId: string,
    tenantId: string,
    timeZone: string,
    reason: string,
    key?: string,
  ): Promise<SubscriptionResult> {
    return this.dataSource.transaction(async (m) => {
      const t = await this.lock(m, tenantId);
      const replay = await this.replay(m, tenantId, 'TIME_ZONE_CHANGED', key, t);
      if (replay) return replay;
      if (t.timeZone === timeZone) return this.result(t, false);
      await m.query(`UPDATE tenants SET time_zone = $2 WHERE id = $1`, [tenantId, timeZone]);
      await writePlatformAudit(
        m,
        actorId,
        tenantId,
        'TIME_ZONE_CHANGED',
        { timeZone: t.timeZone },
        { timeZone, ...(key ? { idempotencyKey: key } : {}) },
        reason,
      );
      return this.result(t, true);
    });
  }

  /** Organisation card: raw and effective status, trial and the latest administrative actions. */
  async card(tenantId: string) {
    const [row] = await this.dataSource.query(
      `SELECT t.id, t.name, t.slug, t.operational_profile AS "operationalProfile",
              t.industry_profile AS "industryProfile", t.subscription_status AS "subscriptionStatus",
              t.is_active AS "isActive", t.activated_at AS "activatedAt", t.trial_started_at AS "trialStartedAt",
              t.trial_ends_at AS "trialEndsAt", t.license_ends_at AS "licenseEndsAt", t.time_zone AS "timeZone",
              CASE WHEN t.plan_assigned_at IS NOT NULL THEN t.plan END AS "plan", t.plan_modules AS "planModules",
              CASE WHEN t.plan_assigned_at IS NOT NULL THEN t.max_users END AS "maxUsers",
              CASE WHEN t.plan_assigned_at IS NOT NULL THEN t.max_warehouses END AS "maxWarehouses",
              (SELECT count(*)::int FROM warehouses w WHERE w.tenant_id = t.id AND w.is_active) AS "warehouseCount",
              (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id AND u.is_active) AS "userCount"
         FROM tenants t WHERE t.id = $1`,
      [tenantId],
    );
    if (!row) throw new NotFoundException('organisation not found');
    return withEffectiveStatus(row, this.now());
  }

  /** Newest first. Only subscription-related operations: invitation rows carry e-mail addresses. */
  async history(tenantId: string, limit = 50) {
    return this.dataSource.query(
      `SELECT a.id, a.operation, a.previous_values AS "previousValues", a.new_values AS "newValues",
              a.reason, a.created_at AS "createdAt", a.actor_user_id AS "actorUserId", u.email AS "actorEmail"
         FROM platform_audit_log a LEFT JOIN users u ON u.id = a.actor_user_id
        WHERE a.target_tenant_id = $1 AND a.operation = ANY($2::text[])
        ORDER BY a.id DESC LIMIT $3`,
      [tenantId, [...SUBSCRIPTION_OPERATIONS], Math.min(Math.max(limit, 1), 200)],
    );
  }

  private async lock(m: EntityManager, tenantId: string) {
    const [r] = await m.query(
      `SELECT id, is_active, activated_at, trial_ends_at, subscription_status, time_zone, plan, plan_modules, plan_assigned_at,
              license_id, license_ends_at
         FROM tenants WHERE id = $1 FOR UPDATE`,
      [tenantId],
    );
    if (!r) throw new NotFoundException('organisation not found');
    return {
      isActive: r.is_active as boolean,
      activatedAt: r.activated_at as Date | null,
      trialEndsAt: r.trial_ends_at as Date | null,
      subscriptionStatus: r.subscription_status as string,
      timeZone: (r.time_zone as string) ?? 'UTC',
      plan: r.plan as string,
      planModules: r.plan_modules as string[] | null,
      planAssignedAt: r.plan_assigned_at as Date | null,
      licenseId: (r.license_id as string) ?? null,
      licenseEndsAt: (r.license_ends_at as Date) ?? null,
    };
  }

  /** A key seen before for this tenant returns its outcome; the same key for another action is refused. */
  private async replay(
    m: EntityManager,
    tenantId: string,
    operation: string,
    key: string | undefined,
    t: Locked,
  ) {
    if (!key) return null;
    const [seen] = await m.query(
      `SELECT operation FROM platform_audit_log WHERE target_tenant_id = $1 AND new_values->>'idempotencyKey' = $2 LIMIT 1`,
      [tenantId, key],
    );
    if (!seen) return null;
    if (seen.operation !== operation)
      throw new ConflictException('idempotencyKey was already used for a different action');
    return this.result(t, false);
  }

  private result(t: Locked, changed: boolean): SubscriptionResult {
    return {
      changed,
      subscriptionStatus: t.subscriptionStatus,
      effectiveSubscriptionStatus: effectiveSubscriptionStatus(t, this.now()),
      trialEndsAt: t.trialEndsAt,
    };
  }
}

type Locked = {
  isActive: boolean;
  activatedAt: Date | null;
  trialEndsAt: Date | null;
  subscriptionStatus: string;
  timeZone: string;
  plan: string;
  planModules: string[] | null;
  planAssignedAt: Date | null;
  licenseId: string | null;
  licenseEndsAt: Date | null;
};

/** On-premise delivery: the terms come from the seller's licence, not from the administrator of the installation. */
const licenseRequired = () => process.env.LICENSE_REQUIRED === 'true';

const needsLicense = () =>
  new AppException(
    'LICENSE_REQUIRED',
    'Условия этой организации задаёт лицензия. Установите новую лицензию от поставщика.',
    HttpStatus.CONFLICT,
  );

/** `subscriptionStatus` stays the stored value; the status every consumer must use is the added field. */
export function withEffectiveStatus<
  T extends {
    subscriptionStatus: string;
    isActive: boolean;
    activatedAt: Date | null;
    trialEndsAt: Date | null;
    licenseEndsAt: Date | null;
  },
>(row: T, now: Date): T & { effectiveSubscriptionStatus: string } {
  return { ...row, effectiveSubscriptionStatus: effectiveSubscriptionStatus(row, now) };
}
