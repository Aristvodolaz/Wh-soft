import { Column, Entity, PrimaryColumn } from 'typeorm';
import { TenantPlan } from '../../auth/domain/entities/tenant.entity';
import { OperationalProfile } from './capability.model';

/**
 * Read model over the existing `tenants` table, limited to organisation profile columns.
 * It does not own the tenant aggregate (auth/ does). Writes to these columns go through this module.
 * `plan` is the existing column and is used as subscriptionPlan.
 */
@Entity('tenants')
export class OrganizationProfile {
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({
    name: 'plan',
    type: 'enum',
    enum: TenantPlan,
    enumName: 'tenant_plan_enum',
    default: TenantPlan.STARTER,
  })
  subscriptionPlan: TenantPlan;

  @Column({
    name: 'operational_profile',
    type: 'varchar',
    length: 16,
    default: OperationalProfile.WMS,
  })
  operationalProfile: OperationalProfile;

  @Column({ name: 'industry_profile', type: 'varchar', length: 32, default: 'GENERAL' })
  industryProfile: string;

  @Column({ name: 'subscription_status', type: 'varchar', length: 16, default: 'ACTIVE' })
  subscriptionStatus: string;

  @Column({ name: 'trial_started_at', type: 'timestamptz', nullable: true, default: null })
  trialStartedAt: Date | null;

  @Column({ name: 'trial_ends_at', type: 'timestamptz', nullable: true, default: null })
  trialEndsAt: Date | null;

  @Column({ name: 'license_ends_at', type: 'timestamptz', nullable: true, default: null })
  licenseEndsAt: Date | null;

  @Column({ name: 'enabled_capabilities', type: 'jsonb', default: '[]' })
  enabledCapabilities: string[];

  /** null = every module. Set when a platform administrator assigns the plan. */
  @Column({ name: 'plan_modules', type: 'jsonb', nullable: true, default: null })
  planModules: string[] | null;
}
