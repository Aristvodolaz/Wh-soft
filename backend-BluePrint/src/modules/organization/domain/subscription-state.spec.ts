import {
  canMutate,
  canTransition,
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
