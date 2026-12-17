import { Capability, entitlementsForPlan, effectiveCapabilities, OperationalProfile } from './capability.model';
import { buildCapabilityView } from './capability-view';
import { SubscriptionStatus } from './subscription-state';
import { trialWindow } from './trial-calendar';

// Controlled clock: every test passes explicit instants, nothing reads the real time.

describe('trialWindow: calendar edge cases', () => {
  it('leap day: start 2028-02-29 ends 2028-05-29 (UTC)', () => {
    const w = trialWindow(new Date('2028-02-29T12:00:00Z'));
    expect(w.trialEndsAt.toISOString()).toBe('2028-05-29T12:00:00.000Z');
  });

  it('year transition: start 2026-11-15 ends 2027-02-15 (UTC)', () => {
    const w = trialWindow(new Date('2026-11-15T08:30:00Z'));
    expect(w.trialEndsAt.toISOString()).toBe('2027-02-15T08:30:00.000Z');
  });

  it('time zone changes the end: 2026-01-30T15:00Z is Jan 31 in Tokyo, so the trial ends Apr 30 in Tokyo (Apr 29 15:00Z) but Apr 30 15:00Z in UTC', () => {
    const at = new Date('2026-01-30T15:00:00Z');
    expect(trialWindow(at).trialEndsAt.toISOString()).toBe('2026-04-30T15:00:00.000Z');
    expect(trialWindow(at, 'Asia/Tokyo').trialEndsAt.toISOString()).toBe('2026-04-29T15:00:00.000Z');
  });
});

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
    expect(v.subscriptionStatus).toBe(SubscriptionStatus.READ_ONLY);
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

  it('entitlementsForPlan depends only on the plan (placeholder: every plan grants everything)', () => {
    expect(entitlementsForPlan('STARTER')).toEqual(entitlementsForPlan('ENTERPRISE'));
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
