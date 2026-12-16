import {
  Capability,
  effectiveCapabilities,
  entitlementsForPlan,
  isCapability,
  isOperationalProfile,
  OperationalProfile,
} from './capability.model';
import { canMutate, resolveTrialExpiry, SubscriptionStatus } from './subscription-state';

export interface OrganizationProfileSnapshot {
  subscriptionPlan: string;
  operationalProfile: string;
  industryProfile: string;
  subscriptionStatus: string;
  trialEndsAt: Date | null;
  enabledCapabilities: readonly unknown[];
}

export interface CapabilityView {
  operationalProfile: OperationalProfile;
  industryProfile: string;
  subscriptionPlan: string;
  /** Effective status after time-driven trial expiry. */
  subscriptionStatus: SubscriptionStatus;
  trialEndsAt: string | null;
  readOnly: boolean;
  capabilities: Capability[];
}

/** Pure composition. Unknown stored values are dropped, not trusted. */
export function buildCapabilityView(
  profile: OrganizationProfileSnapshot,
  now: Date,
): CapabilityView {
  const operationalProfile = isOperationalProfile(profile.operationalProfile)
    ? profile.operationalProfile
    : OperationalProfile.WMS;
  const stored = profile.subscriptionStatus as SubscriptionStatus;
  const status = resolveTrialExpiry(stored, profile.trialEndsAt, now);
  const enabled = profile.enabledCapabilities.filter(isCapability);
  return {
    operationalProfile,
    industryProfile: profile.industryProfile,
    subscriptionPlan: profile.subscriptionPlan,
    subscriptionStatus: status,
    trialEndsAt: profile.trialEndsAt ? profile.trialEndsAt.toISOString() : null,
    readOnly: !canMutate(status),
    capabilities: effectiveCapabilities({
      operationalProfile,
      enabledCapabilities: enabled,
      entitlements: entitlementsForPlan(profile.subscriptionPlan),
      subscriptionStatus: status,
    }),
  };
}
