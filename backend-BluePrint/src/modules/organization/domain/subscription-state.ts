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
  /**
   * Archived organisation. Data is kept, never auto-deleted. Reserved in the model: no transition
   * reaches it yet and the tenants CHECK constraint does not accept it until a migration adds it.
   */
  ARCHIVED = 'ARCHIVED',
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
  [SubscriptionStatus.ARCHIVED]: [],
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
  if (
    status === SubscriptionStatus.TRIAL &&
    trialEndsAt &&
    now.getTime() >= trialEndsAt.getTime()
  ) {
    return transitionSubscription(status, SubscriptionStatus.READ_ONLY);
  }
  return status;
}

export function isSubscriptionStatus(value: unknown): value is SubscriptionStatus {
  return (
    typeof value === 'string' && (Object.values(SubscriptionStatus) as string[]).includes(value)
  );
}

/** The organisation fields the effective status depends on. Column names follow `tenants`. */
export interface SubscriptionSnapshot {
  subscriptionStatus: string;
  trialEndsAt: Date | null;
  /** End of the on-premise licence; null when it has no end or the organisation has none. */
  licenseEndsAt: Date | null;
  /** `tenants.is_active = false` is the administrative block, so it reads as SUSPENDED. */
  isActive: boolean;
  /** Part of the shared contract; activation is already reflected in status and trialEndsAt. */
  activatedAt: Date | null;
}

/**
 * The one status every consumer uses: API guard, platform admin list and card, client UI,
 * permissions and capabilities. Computed at the moment of the request, never from token claims.
 * - inactive tenant -> SUSPENDED;
 * - unknown stored value -> SUSPENDED (fail closed: no access rather than guessed access);
 * - TRIAL at or after trialEndsAt, ACTIVE at or after licenseEndsAt -> EXPIRED (end instant is exclusive).
 */
export function effectiveSubscriptionStatus(
  org: SubscriptionSnapshot,
  now: Date = new Date(),
): SubscriptionStatus {
  if (!org.isActive) return SubscriptionStatus.SUSPENDED;
  if (!isSubscriptionStatus(org.subscriptionStatus)) return SubscriptionStatus.SUSPENDED;
  const status = org.subscriptionStatus;
  const endsAt =
    status === SubscriptionStatus.TRIAL
      ? org.trialEndsAt
      : status === SubscriptionStatus.ACTIVE
        ? org.licenseEndsAt
        : null;
  if (endsAt && now.getTime() >= new Date(endsAt).getTime()) return SubscriptionStatus.EXPIRED;
  return status;
}

/**
 * What a client user of the organisation may do. WRITE: everything. READ: safe reads and
 * explicitly marked read/export endpoints. NONE: nothing (including reads, export and sync).
 * CANCELLED and ARCHIVED are NONE until the product decides otherwise (fail closed).
 */
export type ClientAccess = 'WRITE' | 'READ' | 'NONE';

export function clientAccess(status: SubscriptionStatus): ClientAccess {
  if (canMutate(status)) return 'WRITE';
  if (status === SubscriptionStatus.READ_ONLY || status === SubscriptionStatus.EXPIRED)
    return 'READ';
  return 'NONE';
}
