import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Capability, OperationalProfile } from '../domain/capability.model';
import { buildCapabilityView } from '../domain/capability-view';
import { SubscriptionStatus } from '../domain/subscription-state';
import { DefaultStorageService } from './default-storage.service';
import { OrganizationService } from './organization.service';

type Row = {
  id: string;
  subscriptionPlan: string;
  operationalProfile: string;
  industryProfile: string;
  subscriptionStatus: string;
  trialEndsAt: Date | null;
  enabledCapabilities: string[];
};

const NOW = new Date('2027-06-01T00:00:00Z');
const row = (over: Partial<Row> = {}): Row => ({
  id: 't1',
  subscriptionPlan: 'STARTER',
  operationalProfile: 'MICRO',
  industryProfile: 'GENERAL',
  subscriptionStatus: 'ACTIVE',
  trialEndsAt: null,
  enabledCapabilities: [],
  ...over,
});

function build(profileRow: Row | null) {
  const repo = { findOne: jest.fn().mockResolvedValue(profileRow) };
  const ensure = jest.fn().mockResolvedValue({ warehouseId: 'w', zoneId: 'z', cellId: 'c' });
  const storage = { ensureForTenant: ensure } as unknown as DefaultStorageService;
  const service = new OrganizationService(repo as never, () => NOW, storage);
  return { service, repo, ensure };
}

describe('OrganizationService', () => {
  it('loads the profile by the tenant id it is given', async () => {
    const { service, repo } = build(row());
    await service.getCapabilities('tenant-from-token');
    expect(repo.findOne).toHaveBeenCalledWith({ where: { id: 'tenant-from-token' } });
  });

  it('throws NotFound for an unknown organisation', async () => {
    const { service } = build(null);
    await expect(service.getCapabilities('missing')).rejects.toBeInstanceOf(NotFoundException);
  });

  it('assertCapability forbids a write capability once the trial has expired', async () => {
    const { service } = build(
      row({
        subscriptionStatus: 'TRIAL',
        trialEndsAt: new Date('2027-05-31T00:00:00Z'), // before NOW
        operationalProfile: 'WMS',
      }),
    );
    await expect(service.assertCapability('t1', Capability.INVENTORY_WRITE)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    await expect(service.assertCapability('t1', Capability.INVENTORY_VIEW)).resolves.toBeUndefined();
  });

  it('provisions default storage only for MICRO', async () => {
    const micro = build(row({ operationalProfile: 'MICRO' }));
    await expect(micro.service.provisionDefaultStorage('t1')).resolves.toEqual({
      warehouseId: 'w',
      zoneId: 'z',
      cellId: 'c',
    });
    expect(micro.ensure).toHaveBeenCalledWith('t1');

    for (const p of ['BUSINESS', 'WMS']) {
      const other = build(row({ operationalProfile: p }));
      await expect(other.service.provisionDefaultStorage('t1')).resolves.toBeNull();
      expect(other.ensure).not.toHaveBeenCalled();
    }
  });
});

describe('buildCapabilityView (pure)', () => {
  it('existing organisations keep every capability (WMS default)', () => {
    const view = buildCapabilityView(row({ operationalProfile: 'WMS' }), NOW);
    expect(view.capabilities).toContain(Capability.WAREHOUSE_LAYOUT);
    expect(view.capabilities).toContain(Capability.OPTIMIZATION);
    expect(view.readOnly).toBe(false);
  });

  it('derives READ_ONLY from an expired trial without a persisted change', () => {
    const view = buildCapabilityView(
      row({
        subscriptionStatus: 'TRIAL',
        trialEndsAt: new Date('2027-05-31T23:59:59Z'),
        operationalProfile: 'MICRO',
      }),
      NOW,
    );
    expect(view.subscriptionStatus).toBe(SubscriptionStatus.READ_ONLY);
    expect(view.readOnly).toBe(true);
    // Output follows the Capability enum order.
    expect(view.capabilities).toEqual([Capability.INVENTORY_VIEW, Capability.DATA_EXPORT]);
  });

  it('drops unknown stored capability values and an unknown profile falls back to WMS', () => {
    const view = buildCapabilityView(
      row({
        operationalProfile: 'LEGACY',
        enabledCapabilities: ['NOT_A_CAPABILITY', Capability.WAREHOUSE_LAYOUT] as string[],
      }),
      NOW,
    );
    expect(view.operationalProfile).toBe(OperationalProfile.WMS);
    expect(view.capabilities).toContain(Capability.WAREHOUSE_LAYOUT);
  });

  describe('onboardMicro', () => {
    it('sets MICRO, starts a three-calendar-month trial and provisions storage', async () => {
      const profile = row({ operationalProfile: 'WMS' }) as Row & Record<string, unknown>;
      const repo = { findOne: jest.fn().mockResolvedValue(profile), save: jest.fn().mockResolvedValue(profile) };
      const ensure = jest.fn().mockResolvedValue({ warehouseId: 'w', zoneId: 'z', cellId: 'c' });
      const service = new OrganizationService(repo as never, () => new Date('2026-12-16T10:00:00Z'), {
        ensureForTenant: ensure,
      } as unknown as DefaultStorageService);
      await service.onboardMicro('t1');
      expect(profile).toMatchObject({ operationalProfile: 'MICRO', subscriptionStatus: 'TRIAL' });
      expect((profile.trialEndsAt as Date).toISOString()).toBe('2027-03-16T10:00:00.000Z');
      expect(ensure).toHaveBeenCalledWith('t1');
    });

    it('never restarts an existing trial', async () => {
      const started = new Date('2026-10-01T00:00:00Z');
      const profile = row({ subscriptionStatus: 'TRIAL', trialEndsAt: new Date('2027-01-01T00:00:00Z') }) as Row &
        Record<string, unknown>;
      profile.trialStartedAt = started;
      const repo = { findOne: jest.fn().mockResolvedValue(profile), save: jest.fn() };
      const service = new OrganizationService(repo as never, () => NOW, {
        ensureForTenant: jest.fn().mockResolvedValue({}),
      } as unknown as DefaultStorageService);
      await service.onboardMicro('t1');
      expect(profile.trialStartedAt).toBe(started);
      expect((profile.trialEndsAt as Date).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    });
  });
});
