import {
  canMutate,
  canTransition,
  clientAccess,
  effectiveSubscriptionStatus,
  InvalidSubscriptionTransitionError,
  resolveTrialExpiry,
  SUBSCRIPTION_TRANSITIONS,
  SubscriptionStatus as S,
  transitionSubscription,
} from './subscription-state';

const ALL_STATES = Object.values(S);

describe('subscription state machine', () => {
  const ALLOWED: Array<[S, S]> = [
    [S.TRIAL, S.ACTIVE],
    [S.TRIAL, S.READ_ONLY],
    [S.TRIAL, S.SUSPENDED],
    [S.TRIAL, S.CANCELLED],
    [S.ACTIVE, S.READ_ONLY],
    [S.ACTIVE, S.SUSPENDED],
    [S.ACTIVE, S.CANCELLED],
    [S.READ_ONLY, S.ACTIVE],
    [S.READ_ONLY, S.EXPIRED],
    [S.READ_ONLY, S.SUSPENDED],
    [S.READ_ONLY, S.CANCELLED],
    [S.EXPIRED, S.ACTIVE],
    [S.EXPIRED, S.CANCELLED],
    [S.SUSPENDED, S.ACTIVE],
    [S.SUSPENDED, S.READ_ONLY],
    [S.SUSPENDED, S.CANCELLED],
  ];

  it.each(ALLOWED)('allows %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(true);
    expect(transitionSubscription(from, to)).toBe(to);
  });

  const forbidden: Array<[S, S]> = ALL_STATES.flatMap((from) =>
    ALL_STATES.filter((to) => to !== from && !SUBSCRIPTION_TRANSITIONS[from].includes(to)).map(
      (to) => [from, to] as [S, S],
    ),
  );

  it.each(forbidden)('refuses %s -> %s', (from, to) => {
    expect(canTransition(from, to)).toBe(false);
    expect(() => transitionSubscription(from, to)).toThrow(InvalidSubscriptionTransitionError);
  });

  it('trial expiry cannot skip to EXPIRED (must pass READ_ONLY first)', () => {
    expect(canTransition(S.TRIAL, S.EXPIRED)).toBe(false);
  });

  it('CANCELLED is terminal', () => {
    expect(SUBSCRIPTION_TRANSITIONS[S.CANCELLED]).toEqual([]);
  });

  it('a refused transition carries the states in the error', () => {
    try {
      transitionSubscription(S.CANCELLED, S.ACTIVE);
      throw new Error('expected refusal');
    } catch (e) {
      expect(e).toBeInstanceOf(InvalidSubscriptionTransitionError);
      expect((e as InvalidSubscriptionTransitionError).from).toBe(S.CANCELLED);
      expect((e as InvalidSubscriptionTransitionError).to).toBe(S.ACTIVE);
    }
  });
});

describe('canMutate', () => {
  it('allows writes only in TRIAL and ACTIVE', () => {
    for (const s of ALL_STATES) {
      expect(canMutate(s)).toBe(s === S.TRIAL || s === S.ACTIVE);
    }
  });
});

describe('resolveTrialExpiry', () => {
  const end = new Date('2027-04-30T23:59:59.000Z');

  it('keeps TRIAL before the end instant', () => {
    expect(resolveTrialExpiry(S.TRIAL, end, new Date('2027-04-30T23:59:58.999Z'))).toBe(S.TRIAL);
  });

  it('moves TRIAL to READ_ONLY at exactly the end instant (end is exclusive)', () => {
    expect(resolveTrialExpiry(S.TRIAL, end, end)).toBe(S.READ_ONLY);
  });

  it('moves TRIAL to READ_ONLY after the end instant', () => {
    expect(resolveTrialExpiry(S.TRIAL, end, new Date('2027-05-01T00:00:00Z'))).toBe(S.READ_ONLY);
  });

  it('leaves non-trial states and a missing end untouched', () => {
    const later = new Date('2030-01-01T00:00:00Z');
    expect(resolveTrialExpiry(S.ACTIVE, end, later)).toBe(S.ACTIVE);
    expect(resolveTrialExpiry(S.TRIAL, null, later)).toBe(S.TRIAL);
  });
});

describe('effectiveSubscriptionStatus', () => {
  const org = (over: Partial<Parameters<typeof effectiveSubscriptionStatus>[0]> = {}) => ({
    subscriptionStatus: 'TRIAL',
    trialEndsAt: new Date('2027-04-30T10:00:00.000Z'),
    isActive: true,
    activatedAt: new Date('2027-01-30T10:00:00.000Z'),
    licenseEndsAt: null,
    ...over,
  });

  it('a paid organisation without a licence end stays ACTIVE; at the end instant it is EXPIRED', () => {
    const end = new Date('2028-01-31T00:00:00.000Z');
    const at = (over: object, now: string) =>
      effectiveSubscriptionStatus(org({ subscriptionStatus: 'ACTIVE', ...over }), new Date(now));
    expect(at({}, '2099-01-01T00:00:00Z')).toBe(S.ACTIVE);
    expect(at({ licenseEndsAt: end }, '2028-01-30T23:59:59.999Z')).toBe(S.ACTIVE);
    expect(at({ licenseEndsAt: end }, '2028-01-31T00:00:00.000Z')).toBe(S.EXPIRED);
    expect(
      at({ licenseEndsAt: end, subscriptionStatus: 'SUSPENDED' }, '2029-01-01T00:00:00Z'),
    ).toBe(S.SUSPENDED);
  });

  it('TRIAL one millisecond before trial_ends_at is TRIAL', () => {
    expect(effectiveSubscriptionStatus(org(), new Date('2027-04-30T09:59:59.999Z'))).toBe(S.TRIAL);
  });

  it('TRIAL exactly at trial_ends_at is EXPIRED (end is exclusive)', () => {
    expect(effectiveSubscriptionStatus(org(), new Date('2027-04-30T10:00:00.000Z'))).toBe(
      S.EXPIRED,
    );
  });

  it('TRIAL after trial_ends_at is EXPIRED', () => {
    expect(effectiveSubscriptionStatus(org(), new Date('2027-05-01T00:00:00.000Z'))).toBe(
      S.EXPIRED,
    );
  });

  it('leap year: a trial ending 29 Feb 2028 is still on 28 Feb and over on 29 Feb', () => {
    const leap = org({ trialEndsAt: new Date('2028-02-29T00:00:00.000Z') });
    expect(effectiveSubscriptionStatus(leap, new Date('2028-02-28T23:59:59.999Z'))).toBe(S.TRIAL);
    expect(effectiveSubscriptionStatus(leap, new Date('2028-02-29T00:00:00.000Z'))).toBe(S.EXPIRED);
  });

  it('TRIAL without an end date stays TRIAL', () => {
    expect(effectiveSubscriptionStatus(org({ trialEndsAt: null }), new Date('2099-01-01'))).toBe(
      S.TRIAL,
    );
  });

  it.each([S.PENDING, S.ACTIVE, S.READ_ONLY, S.EXPIRED, S.SUSPENDED, S.CANCELLED, S.ARCHIVED])(
    '%s is returned as stored, regardless of trial_ends_at',
    (s) => {
      expect(
        effectiveSubscriptionStatus(org({ subscriptionStatus: s }), new Date('2099-01-01')),
      ).toBe(s);
    },
  );

  it('an inactive tenant is SUSPENDED whatever the stored status', () => {
    for (const s of ALL_STATES) {
      expect(effectiveSubscriptionStatus(org({ subscriptionStatus: s, isActive: false }))).toBe(
        S.SUSPENDED,
      );
    }
  });

  it('an unknown stored status fails closed as SUSPENDED', () => {
    expect(effectiveSubscriptionStatus(org({ subscriptionStatus: 'trial' }))).toBe(S.SUSPENDED);
    expect(effectiveSubscriptionStatus(org({ subscriptionStatus: '' }))).toBe(S.SUSPENDED);
  });

  it('defaults now to the current time', () => {
    expect(effectiveSubscriptionStatus(org({ trialEndsAt: new Date(Date.now() - 1000) }))).toBe(
      S.EXPIRED,
    );
    expect(effectiveSubscriptionStatus(org({ trialEndsAt: new Date(Date.now() + 60_000) }))).toBe(
      S.TRIAL,
    );
  });
});

describe('clientAccess', () => {
  it.each([
    [S.TRIAL, 'WRITE'],
    [S.ACTIVE, 'WRITE'],
    [S.READ_ONLY, 'READ'],
    [S.EXPIRED, 'READ'],
    [S.PENDING, 'NONE'],
    [S.SUSPENDED, 'NONE'],
    [S.CANCELLED, 'NONE'],
    [S.ARCHIVED, 'NONE'],
  ])('%s -> %s', (s, access) => {
    expect(clientAccess(s)).toBe(access);
  });

  it('covers every status', () => {
    for (const s of ALL_STATES) expect(['WRITE', 'READ', 'NONE']).toContain(clientAccess(s));
  });
});
