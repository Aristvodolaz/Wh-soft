# API contracts: organisation

## GET /organization/capabilities

- Auth: bearer JWT (`AuthGuard('jwt')`) plus `RolesGuard`. Roles: SUPER_ADMIN, WAREHOUSE_ADMIN,
  MANAGER, WORKER, ANALYST.
- Tenant: taken from the verified token (`@TenantId()`). No tenant parameter is accepted.
- Status codes: 200 (view), 401 (no token), 403 (role), 404 (organisation not found).

200 response:

```json
{
  "operationalProfile": "WMS",
  "industryProfile": "GENERAL",
  "subscriptionPlan": "STARTER",
  "subscriptionStatus": "TRIAL",
  "trialEndsAt": "2027-04-30T10:00:00.000Z",
  "readOnly": false,
  "capabilities": ["INVENTORY_VIEW", "INVENTORY_WRITE"]
}
```

- `subscriptionStatus` is the effective status (trial expiry already applied).
- `readOnly` is true when `canMutate` is false.
- `trialEndsAt` is null when no trial exists.

Tests: controller unit spec (`interface/organization.controller.spec.ts`). The HTTP-level contract
test is not written (no supertest harness for this module yet).

## Server-side capability check

`OrganizationService.assertCapability(tenantId, capability)` throws 403 when the capability is not in
the effective set. No other module calls it yet.

## Not in this contract

- No write endpoint for profiles, plan, or subscription status. Changes come from an internal
  process to be defined.
- No trial start endpoint.
- No provisioning endpoint. `OrganizationService.provisionDefaultStorage(tenantId)` is internal and
  returns null unless the profile is MICRO.
