import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { runAsSystem } from '../../../shared/database/tenant-context';
import { AppException } from '../../../shared/exceptions/app.exception';
import { License, LicenseError, readLicense } from '../domain/license';
import {
  canTransition,
  isSubscriptionStatus,
  SubscriptionStatus,
} from '../domain/subscription-state';
import { Clock, ORGANIZATION_CLOCK } from './organization.service';
import { writePlatformAudit } from './platform-audit';

export const LICENSE_KEYS = Symbol('LICENSE_KEYS');
const CHECK_MS = 3_600_000;
const DAY_MS = 86_400_000;
/** Actor of the changes the server makes itself. */
export const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000';

const refused = (code: string, message: string, status = HttpStatus.UNPROCESSABLE_ENTITY) =>
  new AppException(code, message, status);

interface Row {
  id: string;
  subscription_status: string;
  is_active: boolean;
  activated_at: Date | null;
  plan: string;
  plan_modules: string[] | null;
  max_users: number | null;
  max_warehouses: number | null;
  license_id: string | null;
  license_ends_at: Date | null;
  license_clock_at: Date | null;
}
const ROW = `id, subscription_status, is_active, activated_at, plan, plan_modules, max_users, max_warehouses,
             license_id, license_ends_at, license_clock_at`;

/**
 * On-premise licences. The end date is judged on every request (`effectiveSubscriptionStatus`); the hourly
 * check also stores the expiry, so turning the clock back does not undo it, and restores what the licence
 * says when the columns of `tenants` were edited by hand.
 * It does not stop somebody who changes the program or keeps the clock behind: see LICENSING.md.
 */
@Injectable()
export class LicenseService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(LicenseService.name);
  private timer?: NodeJS.Timeout;
  private running: Promise<void> = Promise.resolve();

  constructor(
    private readonly dataSource: DataSource,
    @Inject(ORGANIZATION_CLOCK) private readonly now: Clock,
    @Inject(LICENSE_KEYS) private readonly keys: readonly string[],
  ) {}

  onApplicationBootstrap(): void {
    const run = () => {
      this.running = this.checkAll().catch((err: Error) =>
        this.logger.error(`licence check failed: ${err.message}`),
      );
    };
    run();
    this.timer = setInterval(run, CHECK_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }

  /** Applies a licence. Usage above its limits is not a refusal: work goes on, only new rows are stopped. */
  async activate(actorId: string, tenantId: string, text: string, reason: string) {
    const license = this.read(text);
    if (license.organizationId !== tenantId)
      throw refused(
        'LICENSE_OTHER_ORGANIZATION',
        `Лицензия выдана другой организации (${license.organizationName}). Запросите лицензию для номера ${tenantId}.`,
      );
    return this.dataSource.transaction(async (m) => {
      const t = await this.lock(m, tenantId);
      if (!t) throw AppException.notFound('Organization', tenantId);
      if (t.license_id === license.id && t.subscription_status === SubscriptionStatus.ACTIVE)
        return { changed: false, ...(await this.usage(m, tenantId)) };

      const now = this.now();
      if (now.getTime() < Date.parse(license.issuedAt) - DAY_MS)
        throw refused(
          'LICENSE_CLOCK',
          'Лицензия выдана позже, чем показывают часы сервера. Проверьте дату и время.',
        );
      const [current] = await m.query(
        `SELECT issued_at FROM organization_licenses WHERE tenant_id = $1 AND id <> $2 ORDER BY issued_at DESC LIMIT 1`,
        [tenantId, license.id],
      );
      if (current && new Date(current.issued_at).getTime() >= Date.parse(license.issuedAt))
        throw refused(
          'LICENSE_SUPERSEDED',
          'Уже установлена более новая лицензия.',
          HttpStatus.CONFLICT,
        );
      if (this.expired(license, t.license_id === license.id ? t.license_clock_at : null))
        throw refused('LICENSE_EXPIRED', 'Срок этой лицензии уже закончился.');
      if (!t.activated_at || !t.is_active || !this.mayStart(t.subscription_status))
        throw refused(
          'LICENSE_ORGANIZATION_STATE',
          'Сначала активируйте организацию или снимите её блокировку.',
          HttpStatus.CONFLICT,
        );

      await m.query(
        `UPDATE organization_licenses SET replaced_at = $3 WHERE tenant_id = $1 AND id <> $2 AND replaced_at IS NULL`,
        [tenantId, license.id, now],
      );
      await m.query(
        `INSERT INTO organization_licenses (id, tenant_id, license, issued_at, activated_at, activated_by)
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING`,
        [license.id, tenantId, text.replace(/\s+/g, ''), license.issuedAt, now, actorId],
      );
      await this.apply(m, tenantId, license, now);
      await m.query(
        `UPDATE tenants SET subscription_status = 'ACTIVE', license_clock_at = $2 WHERE id = $1`,
        [tenantId, now],
      );
      await writePlatformAudit(
        m,
        actorId,
        tenantId,
        t.license_id ? 'LICENSE_RENEWED' : 'LICENSE_ACTIVATED',
        { status: t.subscription_status, licenseEndsAt: t.license_ends_at?.toISOString() ?? null },
        { status: SubscriptionStatus.ACTIVE, ...summary(license) },
        reason,
      );
      return { changed: true, ...(await this.usage(m, tenantId)) };
    });
  }

  /** `organizationId` is what the seller needs to issue a licence. Newest licence first. */
  async status(tenantId: string) {
    const [t] = await this.dataSource.query(
      `SELECT name, license_id AS "licenseId", license_ends_at AS "endsAt" FROM tenants WHERE id = $1`,
      [tenantId],
    );
    if (!t) throw AppException.notFound('Organization', tenantId);
    const rows: Record<string, unknown>[] = await this.dataSource.query(
      `SELECT id, license, activated_at AS "activatedAt", replaced_at AS "replacedAt"
         FROM organization_licenses WHERE tenant_id = $1 ORDER BY issued_at DESC LIMIT 100`,
      [tenantId],
    );
    return {
      organizationId: tenantId,
      organizationName: t.name,
      licenseId: t.licenseId,
      endsAt: t.endsAt,
      licenses: rows.map(({ license, ...row }) => {
        try {
          return { ...row, valid: true, ...readLicense(license as string, this.keys) };
        } catch {
          return { ...row, valid: false };
        }
      }),
    };
  }

  async checkAll(): Promise<void> {
    await runAsSystem(async () => {
      const rows: { id: string }[] = await this.dataSource.query(
        `SELECT id FROM tenants WHERE license_id IS NOT NULL`,
      );
      if (rows.length && !this.keys.length) {
        // A delivery built without the key is the seller's mistake; it must not stop a warehouse.
        this.logger.error('this build has no licence key: licences are not checked');
        return;
      }
      for (const { id } of rows) await this.check(id);
    });
  }

  private check(tenantId: string): Promise<void> {
    return this.dataSource.transaction(async (m) => {
      const t = await this.lock(m, tenantId);
      if (!t?.license_id) return;
      const now = this.now();
      if (t.license_clock_at && now.getTime() < t.license_clock_at.getTime() - DAY_MS)
        this.logger.warn(
          `server clock is behind the last seen time ${t.license_clock_at.toISOString()}`,
        );
      await m.query(
        `UPDATE tenants SET license_clock_at = GREATEST(license_clock_at, $2) WHERE id = $1`,
        [tenantId, now],
      );
      if (t.subscription_status !== SubscriptionStatus.ACTIVE) return;

      const license = await this.stored(m, t);
      if (!license || this.expired(license, t.license_clock_at)) {
        await m.query(`UPDATE tenants SET subscription_status = 'EXPIRED' WHERE id = $1`, [
          tenantId,
        ]);
        await writePlatformAudit(
          m,
          SYSTEM_ACTOR,
          tenantId,
          license ? 'LICENSE_EXPIRED' : 'LICENSE_INVALID',
          { status: t.subscription_status },
          { status: SubscriptionStatus.EXPIRED, licenseId: t.license_id },
          null,
        );
        return;
      }
      const before = {
        plan: t.plan,
        modules: t.plan_modules,
        maxUsers: t.max_users,
        maxWarehouses: t.max_warehouses,
        licenseEndsAt: t.license_ends_at?.toISOString() ?? null,
      };
      const { licenseId, ...after } = summary(license);
      if (JSON.stringify(before) === JSON.stringify(after)) return;
      await this.apply(m, tenantId, license, now);
      await writePlatformAudit(
        m,
        SYSTEM_ACTOR,
        tenantId,
        'LICENSE_RESTORED',
        before,
        { licenseId, ...after },
        null,
      );
    });
  }

  private async stored(m: EntityManager, t: Row): Promise<License | null> {
    const [row] = await m.query(
      `SELECT license FROM organization_licenses WHERE id = $1 AND tenant_id = $2`,
      [t.license_id, t.id],
    );
    if (!row) return null;
    try {
      const license = readLicense(row.license, this.keys);
      return license.id === t.license_id && license.organizationId === t.id ? license : null;
    } catch {
      return null;
    }
  }

  private read(text: string): License {
    if (!this.keys.length)
      throw refused(
        'LICENSE_NO_KEY',
        'В этой поставке нет ключа проверки лицензий. Обратитесь к поставщику.',
        HttpStatus.CONFLICT,
      );
    try {
      return readLicense(text, this.keys);
    } catch (err) {
      if (err instanceof LicenseError)
        throw refused('LICENSE_INVALID', `Лицензия не принята: ${err.message}.`);
      throw err;
    }
  }

  private expired(license: License, clockAt: Date | null): boolean {
    const time = Math.max(this.now().getTime(), clockAt?.getTime() ?? 0);
    return license.expiresAt !== null && time >= Date.parse(license.expiresAt);
  }

  /** SUSPENDED is an administrative block: a licence does not lift it. */
  private mayStart(status: string): boolean {
    return (
      status === SubscriptionStatus.ACTIVE ||
      (isSubscriptionStatus(status) &&
        status !== SubscriptionStatus.SUSPENDED &&
        canTransition(status, SubscriptionStatus.ACTIVE))
    );
  }

  private apply(m: EntityManager, tenantId: string, l: License, now: Date): Promise<unknown> {
    return m.query(
      `UPDATE tenants SET plan = $2, max_users = $3, max_warehouses = $4, plan_modules = $5::jsonb,
              plan_assigned_at = COALESCE(plan_assigned_at, $6), license_id = $7, license_ends_at = $8
        WHERE id = $1`,
      [
        tenantId,
        l.plan,
        l.maxUsers,
        l.maxWarehouses,
        l.modules && JSON.stringify(l.modules),
        now,
        l.id,
        l.expiresAt,
      ],
    );
  }

  private async usage(m: EntityManager, tenantId: string) {
    const [row] = await m.query(
      `SELECT max_users AS "maxUsers", max_warehouses AS "maxWarehouses", license_ends_at AS "licenseEndsAt",
              (SELECT count(*)::int FROM users WHERE tenant_id = t.id AND is_active) AS users,
              (SELECT count(*)::int FROM warehouses WHERE tenant_id = t.id AND is_active) AS warehouses
         FROM tenants t WHERE id = $1`,
      [tenantId],
    );
    return {
      ...row,
      overLimit:
        row.users > (row.maxUsers ?? Infinity) || row.warehouses > (row.maxWarehouses ?? Infinity),
    };
  }

  private async lock(m: EntityManager, tenantId: string): Promise<Row | undefined> {
    const [row] = await m.query(`SELECT ${ROW} FROM tenants WHERE id = $1 FOR UPDATE`, [tenantId]);
    return row;
  }
}

function summary(l: License) {
  return {
    licenseId: l.id,
    plan: l.plan as string,
    modules: l.modules as string[] | null,
    maxUsers: l.maxUsers,
    maxWarehouses: l.maxWarehouses,
    licenseEndsAt: l.expiresAt && new Date(l.expiresAt).toISOString(),
  };
}
