# Security plan: authorization and tenant isolation (backend)

Status date: 2026-12-16. Branch `feature/adaptive-inventory-platform`. Scope: `backend-BluePrint/src/shared`, `modules/inventory`, `modules/auth`.

## 1. Route map (mutating endpoints)

Roles come from `@Roles`. A global `APP_GUARD` is not set for `JwtAuthGuard` (see section 3), so each controller adds `@UseGuards(AuthGuard('jwt'), RolesGuard)`.

| Route | Who can call (route) | Notes |
|---|---|---|
| POST /inventory/products | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER | |
| PATCH /inventory/products/:id | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER | |
| POST /inventory/move | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER, WORKER | Per-operation check in service (section 2) |
| POST /inventory/adjust | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER | Also checked in service |
| POST /sync/push | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER, WORKER | Carries INVENTORY_MOVE, which calls `InventoryService.move` |
| POST /tasks | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER | |
| PATCH /tasks/:id/assign, POST /tasks/auto-assign, POST /tasks/:id/cancel | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER | |
| POST /tasks/:id/claim, /start, /complete, /fail | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER, WORKER | Task work |
| POST /orders, PATCH /orders/:id, items, confirm, receive, place, start-picking, deliver, cancel | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER | Orders module (other owner) |
| POST /orders/:id/picks, mark-picked, start-packing, mark-packed | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER, WORKER | Orders module (other owner) |
| POST /orders/:id/ship | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER | Orders module (other owner) |
| POST /employees, PATCH /employees/:id/profile, /role, POST /:id/deactivate, /pin, /shifts | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER | Employees module |
| POST /warehouses, PATCH /warehouses/:id | SUPER_ADMIN, WAREHOUSE_ADMIN | |
| POST /warehouses/:id/zones, POST /warehouses/:id/cells/bulk | SUPER_ADMIN, WAREHOUSE_ADMIN | |
| POST /optimization/... (replenishment/tasks, slotting/apply, loading/plan) | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER | |
| POST /optimization/slotting/validate | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER, ANALYST | Read-only despite POST |
| POST /auth/login, /auth/refresh, /auth/mobile-pin | Public | Token issuance (section 3) |
| POST /auth/logout | Any valid token | Class is `@Public`, but the handler has `AuthGuard('jwt')` |

## 2. Stock operation permissions (implemented)

Map: `backend-BluePrint/src/shared/authz/stock-permissions.ts`.

| Permission | Movement types | Roles |
|---|---|---|
| stock.receive | INBOUND, RETURN | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER, WORKER |
| stock.transfer | TRANSFER | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER, WORKER |
| stock.write_off | OUTBOUND (no destination), DAMAGED; unknown types fail closed here | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER |
| stock.adjust | ADJUSTMENT (count correction) | SUPER_ADMIN, WAREHOUSE_ADMIN, MANAGER |

- The role is read from `users` in the DB for the actor's tenant (`is_active = true`). The request body and token do not set it. A missing user is denied.
- `InventoryService.move` checks the permission before any reads or writes. `sync` reaches the same method, so the check covers both paths.
- WORKER keeps receive and transfer, because that is receiving and task work. WORKER no longer gets OUTBOUND (write-off) or DAMAGED.
- WORKER picking does not use `/inventory/move`. PICK completion goes through `tasks` (`applyPick`), and orders ship through `orders`. Neither needs the move route for OUTBOUND. This is the evidence for denying OUTBOUND to WORKER on this route.

Open decision for the owner: write-offs still have no reason code. `notes` is free text. Business process 11 asks for a write-off type with a reason. That needs a confirmed business rule and a migration, so it is out of scope here.

## 3. Deny by default (gap, not fixed)

- `src/app.module.ts` registers only `ThrottlerGuard` as `APP_GUARD`. `JwtAuthGuard` exists in `shared/guards/jwt-auth.guard.ts` but is not registered, so unannotated routes are not denied by default.
- Fix for the `app.module.ts` owner: add `{ provide: APP_GUARD, useClass: JwtAuthGuard }`. `@Public()` already works with it. The e2e test expects 401 without a token, which matches.
- Proof test: `shared/guards/jwt-auth.guard.spec.ts` registers `JwtAuthGuard` as a global guard in a test module and shows that an unannotated route returns 401 with no or forged token and 200 with a valid token, and that `@Public` routes pass.

### @Public routes (complete list)

| Route | Justification |
|---|---|
| GET /health/live | Liveness probe. No tenant data. |
| GET /health/ready | Readiness probe. Shows database and redis up or down. |
| GET /health | Health summary. Shows database, redis and heap status. Could be trimmed for public exposure. |
| POST /auth/login, /auth/refresh, /auth/mobile-pin | Must be reachable before a token exists. |

Class-level `@Public` on `AuthController` also covers `logout`, but that handler still requires a token, so the logout route is not public in effect.

Not `@Public` and not guarded: **GET /metrics** (`infrastructure/metrics`). It is open today by omission. Prometheus text exposes internal counters. Owner fix: add a guard or IP allowlist, or restrict it at the network level. Owner: infrastructure.

## 4. Tenant isolation (tests)

- `modules/inventory/application/services/tenant-isolation.spec.ts`: two random tenant UUIDs. Fakes filter by tenant the way the repositories and SQL do. Covers products (get, update, list, SKU conflict across tenants), inventory listing, scan (product and cell barcodes), movements, move with a foreign warehouse, move with a foreign item, and adjust with a foreign item. Each case checks that no UPDATE, INSERT or DELETE is issued.
- Limit: these are unit fakes, not PostgreSQL. Composite foreign keys and RLS are not tested here. The `*.pg.spec.ts` files are skipped without a database.

## 5. Residual risks

1. `app.module.ts` lacks global `JwtAuthGuard` (section 3).
2. `GET /metrics` is unauthenticated (section 3).
3. `sync.service.ts` `processOne` maps every error to `RETRY` / `TRANSIENT`. A permission denial for a WORKER OUTBOUND op from the handheld is therefore retried, and `halted` stops the rest of the batch. Owner fix: map `AppException` with status 403 to `REJECTED`. Not changed here (outside ownership).
4. The write-off permission check reads the DB role on every move, which adds one query per move. Acceptable for now.
5. Write-offs have no reason code (section 2).
6. Orders: WORKER can pick and pack (orders owner), and `…/ship` skips write-off without `commandId` (see business process 13/B1). Not changed here.
