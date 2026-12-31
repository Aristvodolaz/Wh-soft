import {
  Capability,
  effectiveCapabilities,
  entitlementsForModules,
  isCapability,
  isOperationalProfile,
  OperationalProfile,
} from './capability.model';
import { allowedModules, PlanModule } from './plan';
import { canMutate, effectiveSubscriptionStatus, SubscriptionStatus } from './subscription-state';

export interface OrganizationProfileSnapshot {
  subscriptionPlan: string;
  operationalProfile: string;
  industryProfile: string;
  subscriptionStatus: string;
  trialEndsAt: Date | null;
  licenseEndsAt?: Date | null;
  enabledCapabilities: readonly unknown[];
  planModules?: readonly string[] | null;
}

export interface CapabilityView {
  /** null when the stored profile is unknown; such an organisation gets no capabilities. */
  operationalProfile: OperationalProfile | null;
  industryProfile: string;
  subscriptionPlan: string;
  /** Effective status after time-driven trial expiry. */
  subscriptionStatus: SubscriptionStatus;
  trialEndsAt: string | null;
  /** End of the licence; null when it has no end or the organisation has none. */
  licenseEndsAt: string | null;
  readOnly: boolean;
  capabilities: Capability[];
  /** Optimisation modules this organisation may use now. */
  modules: readonly PlanModule[];
}

/** Pure composition. Unknown stored values are dropped, not trusted. */
export function buildCapabilityView(
  profile: OrganizationProfileSnapshot,
  now: Date,
): CapabilityView {
  // Unknown profile fails closed: no preset, no enabled extras.
  const operationalProfile = isOperationalProfile(profile.operationalProfile)
    ? profile.operationalProfile
    : null;
  // isActive: an inactive tenant never gets here (JwtStrategy rejects it with 401).
  const status = effectiveSubscriptionStatus(
    {
      subscriptionStatus: profile.subscriptionStatus,
      trialEndsAt: profile.trialEndsAt,
      licenseEndsAt: profile.licenseEndsAt ?? null,
      isActive: true,
      activatedAt: null,
    },
    now,
  );
  const enabled = profile.enabledCapabilities.filter(isCapability);
  const modules = allowedModules(profile.planModules, status);
  return {
    operationalProfile,
    industryProfile: profile.industryProfile,
    subscriptionPlan: profile.subscriptionPlan,
    subscriptionStatus: status,
    trialEndsAt: profile.trialEndsAt ? profile.trialEndsAt.toISOString() : null,
    licenseEndsAt: profile.licenseEndsAt?.toISOString() ?? null,
    readOnly: !canMutate(status),
    capabilities: operationalProfile
      ? effectiveCapabilities({
          operationalProfile,
          enabledCapabilities: enabled,
          entitlements: entitlementsForModules(modules),
          subscriptionStatus: status,
        })
      : [],
    modules,
  };
}
