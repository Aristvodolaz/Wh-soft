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

## MICRO endpoints (`/micro`, tenant and actor from the token)

Code: `modules/organization/interface/micro.controller.ts`, `application/micro-stock.service.ts`.
Whole units only (integer schema); fractional quantities are not supported. Every write needs
`Idempotency` as a client-generated UUID in the body (`idempotencyKey`); it is claimed in
`sync_operations (tenant_id, op_id)` in the same transaction as the stock effect (90-day retention,
same as the sync ledger). Repeat with the same key and body: nothing changes, response has
`replayed: true`. Same key, different body: 409. Non-MICRO organisation: 422. Read-only
subscription: 403 on writes (capability `INVENTORY_WRITE` or `RECEIVING`).

| Method and path | Roles | Notes |
|---|---|---|
| GET `/micro/summary` | all | product count, low and out-of-stock counts, 5 recent movements |
| GET `/micro/products?search&limit&offset` | all | balance and status (`IN_STOCK`, `LOW`, `OUT_OF_STOCK`) |
| GET `/micro/products/:id` | all | |
| POST `/micro/products` | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER | name, optional sku (auto), barcode, unit, `openingBalance`, `lowStockThreshold` |
| POST `/micro/products/:id/receive` | + WORKER | `quantity`, `note` |
| POST `/micro/products/:id/issue` | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER | `quantity`, `note` (reason); goes through `InventoryService.move` OUTBOUND |
| GET `/micro/movements?productId&cursor&limit` | all | newest first, cursor paging |

Known gap: the engine has no "add units" primitive outside inbound orders, so receive and opening
balance insert one INBOUND movement and one balance row in `micro-stock.service.ts`
(`addStock`). Move that primitive into the inventory module when its owner agrees.
`OrganizationService.onboardMicro(tenantId, tz)` sets MICRO, starts the trial once, provisions
default storage; no HTTP route and no public sign-up flow exists yet.
