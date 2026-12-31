import {
  Capability,
  CAPABILITIES,
  effectiveCapabilities,
  OperationalProfile,
  PROFILE_PRESETS,
} from './capability.model';
import { SubscriptionStatus } from './subscription-state';

const ALL = [...CAPABILITIES];

describe('capability model', () => {
  it('MICRO preset is the smallest, WMS grants every capability', () => {
    expect(PROFILE_PRESETS[OperationalProfile.MICRO]).toEqual([
      Capability.INVENTORY_VIEW,
      Capability.INVENTORY_WRITE,
      Capability.RECEIVING,
      Capability.DATA_EXPORT,
    ]);
    expect(PROFILE_PRESETS[OperationalProfile.WMS]).toEqual(ALL);
    expect(PROFILE_PRESETS[OperationalProfile.BUSINESS].length).toBeGreaterThan(
      PROFILE_PRESETS[OperationalProfile.MICRO].length,
    );
  });

  it('effective set for a profile with full entitlement and an active subscription is the preset', () => {
    const effective = effectiveCapabilities({
      operationalProfile: OperationalProfile.MICRO,
      enabledCapabilities: [],
      entitlements: ALL,
      subscriptionStatus: SubscriptionStatus.ACTIVE,
    });
    expect(effective).toEqual(PROFILE_PRESETS[OperationalProfile.MICRO]);
  });

  it('enabledCapabilities adds to the preset and never removes from it', () => {
    const effective = effectiveCapabilities({
      operationalProfile: OperationalProfile.MICRO,
      enabledCapabilities: [Capability.WAREHOUSE_LAYOUT],
      entitlements: ALL,
      subscriptionStatus: SubscriptionStatus.ACTIVE,
    });
    expect(effective).toContain(Capability.WAREHOUSE_LAYOUT);
    expect(effective).toContain(Capability.INVENTORY_WRITE);
  });

  it('entitlements gate the result: a capability not entitled is removed', () => {
    const effective = effectiveCapabilities({
      operationalProfile: OperationalProfile.WMS,
      enabledCapabilities: [],
      entitlements: [Capability.INVENTORY_VIEW],
      subscriptionStatus: SubscriptionStatus.ACTIVE,
    });
    expect(effective).toEqual([Capability.INVENTORY_VIEW]);
  });

  it('read-only states keep READ and EXPORT and remove every WRITE capability', () => {
    for (const status of [
      SubscriptionStatus.READ_ONLY,
      SubscriptionStatus.EXPIRED,
      SubscriptionStatus.SUSPENDED,
      SubscriptionStatus.CANCELLED,
    ]) {
      const effective = effectiveCapabilities({
        operationalProfile: OperationalProfile.WMS,
        enabledCapabilities: [],
        entitlements: ALL,
        subscriptionStatus: status,
      });
      expect(effective).toEqual(
        ALL.filter(
          (c) =>
            c === Capability.INVENTORY_VIEW ||
            c === Capability.ANALYTICS_VIEW ||
            c === Capability.DATA_EXPORT,
        ),
      );
      expect(effective).toContain(Capability.DATA_EXPORT);
    }
  });

  it('TRIAL keeps write capabilities', () => {
    const effective = effectiveCapabilities({
      operationalProfile: OperationalProfile.BUSINESS,
      enabledCapabilities: [],
      entitlements: ALL,
      subscriptionStatus: SubscriptionStatus.TRIAL,
    });
    expect(effective).toContain(Capability.INVENTORY_WRITE);
    expect(effective).toContain(Capability.ORDER_FULFILLMENT);
  });

  it('output follows the enum order and has no duplicates', () => {
    const effective = effectiveCapabilities({
      operationalProfile: OperationalProfile.WMS,
      enabledCapabilities: [Capability.INVENTORY_VIEW, Capability.INVENTORY_VIEW],
      entitlements: [...ALL, ...ALL],
      subscriptionStatus: SubscriptionStatus.ACTIVE,
    });
    expect(effective).toEqual(ALL);
  });
});
