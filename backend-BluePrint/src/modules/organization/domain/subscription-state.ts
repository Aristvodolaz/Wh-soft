/**
 * Subscription lifecycle as a pure state machine. No I/O, no clock: callers pass `now`.
 * Data is never deleted in any state. Export is allowed in every state (see capability model).
 */
export enum SubscriptionStatus {
  /** Organisation created but not yet activated. No trial, no operational access. */
  PENDING = 'PENDING',
  TRIAL = 'TRIAL',
  ACTIVE = 'ACTIVE',
  EXPIRED = 'EXPIRED',
  READ_ONLY = 'READ_ONLY',
  SUSPENDED = 'SUSPENDED',
  CANCELLED = 'CANCELLED',
}

export const SUBSCRIPTION_TRANSITIONS: Readonly<
  Record<SubscriptionStatus, readonly SubscriptionStatus[]>
> = {
  // Activation starts the trial. Nothing else moves a pending organisation.
  [SubscriptionStatus.PENDING]: [SubscriptionStatus.TRIAL, SubscriptionStatus.CANCELLED],
  [SubscriptionStatus.TRIAL]: [
    SubscriptionStatus.ACTIVE,
    SubscriptionStatus.READ_ONLY,
    SubscriptionStatus.SUSPENDED,
    SubscriptionStatus.CANCELLED,
  ],
  [SubscriptionStatus.ACTIVE]: [
    SubscriptionStatus.READ_ONLY,
    SubscriptionStatus.SUSPENDED,
    SubscriptionStatus.CANCELLED,
  ],
  // Expiry lands here first. EXPIRED is a later, operator-driven step (retention window closed).
  [SubscriptionStatus.READ_ONLY]: [
    SubscriptionStatus.ACTIVE,
    SubscriptionStatus.EXPIRED,
    SubscriptionStatus.SUSPENDED,
    SubscriptionStatus.CANCELLED,
  ],
  [SubscriptionStatus.EXPIRED]: [SubscriptionStatus.ACTIVE, SubscriptionStatus.CANCELLED],
  [SubscriptionStatus.SUSPENDED]: [
    SubscriptionStatus.ACTIVE,
    SubscriptionStatus.READ_ONLY,
    SubscriptionStatus.CANCELLED,
  ],
  [SubscriptionStatus.CANCELLED]: [],
};

const MUTABLE: ReadonlySet<SubscriptionStatus> = new Set([
  SubscriptionStatus.TRIAL,
  SubscriptionStatus.ACTIVE,
]);

export class InvalidSubscriptionTransitionError extends Error {
  constructor(
    readonly from: SubscriptionStatus,
    readonly to: SubscriptionStatus,
  ) {
    super(`Subscription transition ${from} -> ${to} is not allowed`);
    this.name = 'InvalidSubscriptionTransitionError';
  }
}

export function canTransition(from: SubscriptionStatus, to: SubscriptionStatus): boolean {
  return SUBSCRIPTION_TRANSITIONS[from].includes(to);
}

export function transitionSubscription(
  from: SubscriptionStatus,
  to: SubscriptionStatus,
): SubscriptionStatus {
  if (!canTransition(from, to)) throw new InvalidSubscriptionTransitionError(from, to);
  return to;
}

/** Write commands (stock, orders, tasks, layout, employees, sync) are allowed only in these states. */
export function canMutate(status: SubscriptionStatus): boolean {
  return MUTABLE.has(status);
}

/**
 * Trial expiry is time-driven. A TRIAL whose end instant has passed becomes READ_ONLY even if
 * nothing has persisted the change yet, so enforcement never depends on a background job.
 * The end instant is exclusive: at exactly trialEndsAt the trial is over.
 */
export function resolveTrialExpiry(
  status: SubscriptionStatus,
  trialEndsAt: Date | null,
  now: Date,
): SubscriptionStatus {
  if (status === SubscriptionStatus.TRIAL && trialEndsAt && now.getTime() >= trialEndsAt.getTime()) {
    return transitionSubscription(status, SubscriptionStatus.READ_ONLY);
  }
  return status;
}
