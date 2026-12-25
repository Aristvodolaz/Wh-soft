import { PlanModule } from './plan';
import { canMutate, SubscriptionStatus } from './subscription-state';

/**
 * Operational profiles are configuration presets over one inventory engine, not separate products.
 * They are independent of industryProfile, enabledCapabilities, subscriptionPlan and subscriptionStatus.
 */
export enum OperationalProfile {
  MICRO = 'MICRO',
  BUSINESS = 'BUSINESS',
  WMS = 'WMS',
}

export enum Capability {
  INVENTORY_VIEW = 'INVENTORY_VIEW',
  INVENTORY_WRITE = 'INVENTORY_WRITE',
  RECEIVING = 'RECEIVING',
  ORDER_FULFILLMENT = 'ORDER_FULFILLMENT',
  TASK_MANAGEMENT = 'TASK_MANAGEMENT',
  WAREHOUSE_LAYOUT = 'WAREHOUSE_LAYOUT',
  EMPLOYEE_MANAGEMENT = 'EMPLOYEE_MANAGEMENT',
  ANALYTICS_VIEW = 'ANALYTICS_VIEW',
  OPTIMIZATION = 'OPTIMIZATION',
  DATA_EXPORT = 'DATA_EXPORT',
}

export const CAPABILITIES: readonly Capability[] = Object.values(Capability);

/**
 * READ and EXPORT stay available in every subscription state. WRITE is removed in read-only states.
 * OPTIMIZATION is classed WRITE because it may persist plans; reclassify if it proves side-effect free.
 */
export type CapabilityAccess = 'READ' | 'WRITE' | 'EXPORT';

export const CAPABILITY_ACCESS: Readonly<Record<Capability, CapabilityAccess>> = {
  [Capability.INVENTORY_VIEW]: 'READ',
  [Capability.INVENTORY_WRITE]: 'WRITE',
  [Capability.RECEIVING]: 'WRITE',
  [Capability.ORDER_FULFILLMENT]: 'WRITE',
  [Capability.TASK_MANAGEMENT]: 'WRITE',
  [Capability.WAREHOUSE_LAYOUT]: 'WRITE',
  [Capability.EMPLOYEE_MANAGEMENT]: 'WRITE',
  [Capability.ANALYTICS_VIEW]: 'READ',
  [Capability.OPTIMIZATION]: 'WRITE',
  [Capability.DATA_EXPORT]: 'EXPORT',
};

/** Proposed presets. Each profile lists the capabilities it turns on by default. Needs confirmation. */
const MICRO_PRESET: readonly Capability[] = [
  Capability.INVENTORY_VIEW,
  Capability.INVENTORY_WRITE,
  Capability.RECEIVING,
  Capability.DATA_EXPORT,
];

const BUSINESS_PRESET: readonly Capability[] = [
  ...MICRO_PRESET,
  Capability.ORDER_FULFILLMENT,
  Capability.TASK_MANAGEMENT,
  Capability.ANALYTICS_VIEW,
];

export const PROFILE_PRESETS: Readonly<Record<OperationalProfile, readonly Capability[]>> = {
  [OperationalProfile.MICRO]: MICRO_PRESET,
  [OperationalProfile.BUSINESS]: BUSINESS_PRESET,
  [OperationalProfile.WMS]: CAPABILITIES,
};

/** Plans differ only in optimisation modules (and in user/warehouse counts, enforced by the database). */
export function entitlementsForModules(modules: readonly PlanModule[]): readonly Capability[] {
  return modules.length ? CAPABILITIES : CAPABILITIES.filter((c) => c !== Capability.OPTIMIZATION);
}

export interface CapabilityInput {
  operationalProfile: OperationalProfile;
  /** Additive to the profile preset. Cannot remove a capability a preset grants. */
  enabledCapabilities: readonly Capability[];
  entitlements: readonly Capability[];
  subscriptionStatus: SubscriptionStatus;
}

/**
 * Effective capabilities = (profile preset U enabled) intersect entitlements, then WRITE capabilities
 * are dropped when the subscription cannot mutate. Output follows the CAPABILITIES order.
 */
export function effectiveCapabilities(input: CapabilityInput): Capability[] {
  const base = new Set<Capability>([
    ...PROFILE_PRESETS[input.operationalProfile],
    ...input.enabledCapabilities,
  ]);
  const entitled = new Set<Capability>(input.entitlements);
  const writable = canMutate(input.subscriptionStatus);
  return CAPABILITIES.filter(
    (c) => base.has(c) && entitled.has(c) && (writable || CAPABILITY_ACCESS[c] !== 'WRITE'),
  );
}

export function isCapability(value: unknown): value is Capability {
  return typeof value === 'string' && (CAPABILITIES as readonly string[]).includes(value);
}

export function isOperationalProfile(value: unknown): value is OperationalProfile {
  return (
    typeof value === 'string' && (Object.values(OperationalProfile) as string[]).includes(value)
  );
}
