# Trial lifecycle

Code: `domain/trial-calendar.ts` (calendar arithmetic), `domain/subscription-state.ts` (state machine).
Status: IMPLEMENTED as pure functions with a controllable clock. Not yet scheduled or persisted by a job.

## Trial window

- Starts at workspace activation (`activatedAt`, an instant).
- Length: three calendar months, in the organisation's IANA time zone. UTC when none is given.
- `trialEndsAt = activation wall-clock time + 3 calendar months`, then converted back to an instant.
- The end is exclusive: the trial is over at exactly `trialEndsAt`.
- Month-end clamping: the day is clamped to the last day of the target month.
  - Jan 31 + 3 = Apr 30. Nov 30 + 3 = Feb 28 (common year) or Feb 29 (leap year). May 31 + 3 = Aug 31.
  - December rolls to the next year (Dec 16 2026 + 3 = Mar 16 2027).
- Known limit: a wall-clock time inside a DST gap resolves to the shifted instant.

## States

`TRIAL`, `ACTIVE`, `EXPIRED`, `READ_ONLY`, `SUSPENDED`, `CANCELLED`.

Allowed transitions (`SUBSCRIPTION_TRANSITIONS`):

| From | To |
|---|---|
| TRIAL | ACTIVE, READ_ONLY, SUSPENDED, CANCELLED |
| ACTIVE | READ_ONLY, SUSPENDED, CANCELLED |
| READ_ONLY | ACTIVE, EXPIRED, SUSPENDED, CANCELLED |
| EXPIRED | ACTIVE, CANCELLED |
| SUSPENDED | ACTIVE, READ_ONLY, CANCELLED |
| CANCELLED | none (terminal) |

Every other pair is refused with `InvalidSubscriptionTransitionError`. Expiry must go through READ_ONLY.

## Expiry and read-only

- `resolveTrialExpiry(status, trialEndsAt, now)`: a TRIAL at or after `trialEndsAt` is READ_ONLY.
  The service derives this on every read, so enforcement does not depend on a background job.
- `canMutate(status)` is true only for TRIAL and ACTIVE. Every write capability is removed in the
  other states. Stock rules are not changed.
- Data is never deleted. Export (DATA_EXPORT) stays available in every state.
- EXPIRED is a later, explicit step from READ_ONLY (retention window closed). Nothing in code moves
  to EXPIRED automatically yet.

## Open items

- Who records ACTIVE (activation, payment) is not defined. No payment provider, no pricing, no
  automatic charges, by decision.
- No persisted transition or audit log yet. The stored status is not updated on expiry.
- The organisation creation flow must set TRIAL and `trial_ends_at` explicitly. Column defaults are
  ACTIVE with no trial, which is correct for existing organisations.
