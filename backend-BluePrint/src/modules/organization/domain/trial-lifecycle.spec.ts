import {
  Capability,
  entitlementsForModules,
  effectiveCapabilities,
  OperationalProfile,
} from './capability.model';
import { buildCapabilityView } from './capability-view';
import { SubscriptionStatus } from './subscription-state';
import { PlanModule } from './plan';

// Controlled clock: every test passes explicit instants, nothing reads the real time.

describe('read-only exactly at trial end (buildCapabilityView)', () => {
  const trialEndsAt = new Date('2027-04-30T10:00:00.000Z');
  const profile = {
    subscriptionPlan: 'STARTER',
    operationalProfile: 'MICRO',
    industryProfile: 'GENERAL',
    subscriptionStatus: 'TRIAL',
    trialEndsAt,
    enabledCapabilities: [] as string[],
  };

  it('one millisecond before the end the trial is writable', () => {
    const v = buildCapabilityView(profile, new Date(trialEndsAt.getTime() - 1));
    expect(v.subscriptionStatus).toBe(SubscriptionStatus.TRIAL);
    expect(v.readOnly).toBe(false);
    expect(v.capabilities).toContain(Capability.INVENTORY_WRITE);
  });

  it('at the end instant the view is read-only, keeps view and export, loses writes', () => {
    const v = buildCapabilityView(profile, trialEndsAt);
    // Product decision: TRIAL past trial_ends_at is EXPIRED (was READ_ONLY); access is identical.
    expect(v.subscriptionStatus).toBe(SubscriptionStatus.EXPIRED);
    expect(v.readOnly).toBe(true);
    expect(v.capabilities).toEqual([Capability.INVENTORY_VIEW, Capability.DATA_EXPORT]);
  });
});

describe('entitlements are separate from user permissions', () => {
  it('capability inputs and outputs carry no user, role or permission field', () => {
    const view = buildCapabilityView(
      {
        subscriptionPlan: 'STARTER',
        operationalProfile: 'WMS',
        industryProfile: 'GENERAL',
        subscriptionStatus: 'ACTIVE',
        trialEndsAt: null,
        enabledCapabilities: [],
      },
      new Date('2027-06-01T00:00:00Z'),
    );
    expect(Object.keys(view).join(',')).not.toMatch(/user|role|permission/i);
  });

  it('optimisation is entitled only when the plan has at least one module', () => {
    expect(entitlementsForModules([PlanModule.LOADING])).toContain(Capability.OPTIMIZATION);
    expect(entitlementsForModules([])).not.toContain(Capability.OPTIMIZATION);
    expect(entitlementsForModules([])).toContain(Capability.INVENTORY_WRITE);
  });

  it('the trial opens every module; afterwards the assigned ones apply', () => {
    const base = {
      subscriptionPlan: 'STARTER',
      operationalProfile: 'WMS',
      industryProfile: 'GENERAL',
      trialEndsAt: null,
      enabledCapabilities: [],
      planModules: ['SLOTTING'],
    };
    const at = new Date('2027-06-01T00:00:00Z');
    expect(buildCapabilityView({ ...base, subscriptionStatus: 'TRIAL' }, at).modules).toHaveLength(
      4,
    );
    expect(buildCapabilityView({ ...base, subscriptionStatus: 'ACTIVE' }, at).modules).toEqual([
      'SLOTTING',
    ]);
    expect(
      buildCapabilityView({ ...base, planModules: null, subscriptionStatus: 'ACTIVE' }, at).modules,
    ).toHaveLength(4);
  });

  it('a narrower entitlement set removes capabilities regardless of the profile preset', () => {
    const effective = effectiveCapabilities({
      operationalProfile: OperationalProfile.BUSINESS,
      enabledCapabilities: [],
      entitlements: [Capability.INVENTORY_VIEW],
      subscriptionStatus: SubscriptionStatus.ACTIVE,
    });
    expect(effective).toEqual([Capability.INVENTORY_VIEW]);
  });
});
