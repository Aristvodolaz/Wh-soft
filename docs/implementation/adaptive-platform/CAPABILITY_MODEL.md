# Capability model

Code: `backend-BluePrint/src/modules/organization/domain/capability.model.ts`, `capability-view.ts`.
Status: IMPLEMENTED. The per-profile preset contents are a proposal and need confirmation.

## Independent fields

| Field | Source column | Meaning |
|---|---|---|
| `operationalProfile` | `tenants.operational_profile` (MICRO, BUSINESS, WMS) | Preset of capabilities. Not a separate product or inventory engine. |
| `industryProfile` | `tenants.industry_profile` | Industry configuration. Only `GENERAL` is allowed today. |
| `enabledCapabilities` | `tenants.enabled_capabilities` (jsonb array) | Additive opt-ins on top of the preset. |
| `subscriptionPlan` | `tenants.plan` (existing column) | Plan entitlements. |
| `subscriptionStatus` | `tenants.subscription_status` | Lifecycle state, see `TRIAL_LIFECYCLE.md`. |

No field is derived from another. They are not merged into one enum.

## Capabilities and access

| Capability | Access | Notes |
|---|---|---|
| INVENTORY_VIEW | READ | |
| INVENTORY_WRITE | WRITE | Stock commands. Business rules unchanged. |
| RECEIVING | WRITE | |
| ORDER_FULFILLMENT | WRITE | |
| TASK_MANAGEMENT | WRITE | |
| WAREHOUSE_LAYOUT | WRITE | Zones and cells beyond the default storage. |
| EMPLOYEE_MANAGEMENT | WRITE | |
| ANALYTICS_VIEW | READ | |
| OPTIMIZATION | WRITE | Classed WRITE because it may persist plans. Reclassify if side-effect free. |
| DATA_EXPORT | EXPORT | Available in every subscription state. |

## Presets (proposed)

- MICRO: INVENTORY_VIEW, INVENTORY_WRITE, RECEIVING, DATA_EXPORT
- BUSINESS: MICRO plus ORDER_FULFILLMENT, TASK_MANAGEMENT, ANALYTICS_VIEW
- WMS: every capability

## Effective capabilities

```
base      = preset(operationalProfile) U enabledCapabilities
entitled  = base intersect entitlementsForPlan(subscriptionPlan)
effective = entitled, minus WRITE capabilities when canMutate(status) is false
```

- `enabledCapabilities` cannot remove a preset capability. Removing one requires a different profile.
- `entitlementsForPlan` returns every capability for every plan. This is a placeholder until the
  plan matrix is approved. No plan gates a feature yet.
- Unknown stored capability values are dropped. An unknown stored profile falls back to WMS.
- The result follows the enum order and has no duplicates.

## Enforcement

- The server computes the result. The client never sends its own capability set.
- `OrganizationService.assertCapability(tenantId, capability)` throws 403 when the capability is missing.
  Mutating endpoints in other modules must call it. Wiring is not done (see API_CONTRACTS.md).

## Verified by tests

Last run: `npx jest src/modules/organization` gave 95 passed, 12 skipped (PostgreSQL specs, not run).

| Behaviour | Test file |
|---|---|
| Presets; effective set; additive `enabledCapabilities`; entitlements remove capabilities; read-only states keep VIEW and EXPORT only; no duplicates, enum order | `domain/capability.model.spec.ts` |
| View built from a snapshot: WMS default, unknown values dropped, expiry derived without persistence | `application/organization.service.spec.ts` |
| Read-only exactly at the trial end instant; view fields carry no user/role/permission data; entitlements depend only on the plan | `domain/trial-lifecycle.spec.ts` |
| `assertCapability` 403 on missing capability; storage provisioned only for MICRO | `application/organization.service.spec.ts` |

## NOT implemented

- Entitlements are a placeholder: `entitlementsForPlan` grants every capability to every plan. No test
  shows real plan gating; the narrow-entitlement test passes entitlements directly to the pure function.
- Separation from user permissions is shown only structurally (no user or role input exists in this
  module). No test combines this model with the role/permission system of other modules.
- `assertCapability` is not wired into mutating endpoints of other modules.
