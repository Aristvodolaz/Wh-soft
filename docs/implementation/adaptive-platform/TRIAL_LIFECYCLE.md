# Trial lifecycle

Code: `domain/trial-calendar.ts` (calendar arithmetic), `domain/subscription-state.ts` (state machine).
Status: IMPLEMENTED as pure functions with a controllable clock. Not yet scheduled or persisted by a job.

## Trial window

- Starts at workspace activation (`activatedAt`, an instant).
- Length: three calendar months (owner's decision of 2027-01-01; the business plan, p. 24, says 30 days). Trials activated from 2026-12-25 to 2026-12-31 got 30 days; a trial already started keeps its stored end date.
- The end is exclusive: the trial is over at exactly `trialEndsAt`.
- Extensions by calendar months use the wall-clock time in the organisation's IANA time zone (UTC when none is given) and clamp to the last day of a shorter month: Jan 31 + 3 = Apr 30.
- A wall-clock time skipped by DST moves forward by the jump: 02:30 becomes 03:30.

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

## Verified by tests (Jest, backend-BluePrint, `npx jest src/modules/organization`)

Last run: 9 suites passed, 2 skipped (PostgreSQL specs, not run); 95 tests passed, 12 skipped.
All use explicit instants or an injected clock, never the real time.

| Behaviour | Test file |
|---|---|
| Jan 31 + 3 = Apr 30; Nov 30 + 3 = Feb 28 / Feb 29; May 31 + 3 = Aug 31; Dec rolls the year | `domain/trial-calendar.spec.ts` |
| Time zone: New York DST, Kolkata fixed offset, Berlin year crossing, DST conversion | `domain/trial-calendar.spec.ts` |
| Time zone date boundary: 2027-01-31T23:30Z is 2027-02-01 in Asia/Tokyo | `domain/trial-lifecycle.spec.ts` |
| All allowed and refused transitions; CANCELLED terminal; TRIAL cannot jump to EXPIRED | `domain/subscription-state.spec.ts` |
| `resolveTrialExpiry`: end is exclusive (TRIAL 1 ms before, READ_ONLY at the instant) | `domain/subscription-state.spec.ts`, `domain/trial-lifecycle.spec.ts` |
| Expired trial gives read-only view and 403 on write capability, no persisted change | `application/organization.service.spec.ts`, `domain/trial-lifecycle.spec.ts` |
| `onboardMicro` starts a three-month trial and never restarts an existing one | `application/organization.service.spec.ts` |

## NOT implemented

- EXPIRED is never persisted or reached automatically. It is only a valid manual transition target.
- The stored status is not updated when a trial lapses; READ_ONLY is derived on read.
- No trial reminders or notifications.
- No sign-up route that creates an organisation in TRIAL. Only `onboardMicro` on an existing organisation.
- No ACTIVE activation or payment flow.
- Not tested against a real database in this run (PostgreSQL specs skipped).
