# Security plan: authorization and tenant isolation (backend)

Status date: 2026-12-16. Branch `feature/adaptive-inventory-platform`. Scope: `backend-BluePrint/src/shared`, `modules/inventory`, `modules/auth`.

## 1. Route map (mutating endpoints)

Roles come from `@Roles`. `JwtAuthGuard` is a global `APP_GUARD` (deny by default, section 3). Controllers still add `@UseGuards(AuthGuard('jwt'), RolesGuard)`, so the JWT is verified twice per request. Removing the local guards belongs to the module owners.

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
| POST /auth/login, /auth/refresh, /auth/mobile-pin | Public (`@Public` on the handler) | Token issuance. Refresh needs a refresh token (section 3) |
| POST /auth/logout | Any valid access token | Not `@Public`. Guarded by the global guard and `AuthGuard('jwt')` |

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

## 3. Authentication and deny by default (implemented 2026-12-16)

### Root cause of the empty-body 401 on login

- `POST /auth/login` used `AuthGuard('local')`. Guards run before pipes, so the ValidationPipe never saw the body.
- passport-local answers an empty or partial body with `info.message = 'Missing credentials'` and status 400. `@nestjs/passport`'s default `handleRequest` discards that and throws a generic 401.
- Fix: `modules/auth/interface/guards/credentials-auth.guard.ts` (`CredentialsAuthGuard`) keeps 400 for missing fields and returns a generic 401 for wrong credentials or PIN. Validation was not moved in front of authentication.
- The ValidationPipe does not validate the login body at all (there is no `@Body()` on the login handler). Shape checks happen in `LocalStrategy` and `MobilePinStrategy`, which throw 400.

### Global guard

- `app.module.ts` registers `JwtAuthGuard` as `APP_GUARD` after `ThrottlerGuard`. Every route needs a valid access token unless it is `@Public()`.
- `@Public()` is on: login, refresh, mobile-pin (handler level, not class level), health (`live`, `ready`, summary), and metrics (section 3.3).
- Refresh is public to the global guard only. It is authenticated by `AuthGuard('jwt-refresh')`, which requires a refresh-signed token.
- Logout is not public. It needs an access token.
- Proof: `shared/guards/app-guards.spec.ts` (AppModule registers the guard), `modules/auth/interface/controllers/auth-http.spec.ts` (HTTP matrix), `test/auth-public-routes.e2e-spec.ts` (real AppModule and Postgres, fake Redis client).

### Public routes (current)

| Route | Status | Justification |
|---|---|---|
| POST /api/v1/auth/login | `@Public` + credentials guard | Issues tokens. 400 for empty or malformed input, 401 for wrong credentials. |
| POST /api/v1/auth/refresh | `@Public` + refresh-token guard | Rotates the session. No access token. |
| POST /api/v1/auth/mobile-pin | `@Public` + credentials guard | Issues tokens for WORKER only. |
| GET /api/health/live | `@Public` | Liveness. Returns `{ status: 'ok' }`. |
| GET /api/health/ready, GET /api/health | `@Public` | **Not minimal yet (BLOCKED, section 3.4).** |
| GET /api/metrics | `@Public` (skips the user JWT only) + `MetricsTokenGuard` | Monitoring credential, section 3.3. |

Every other controller route requires an access token from the global guard, and most also run `RolesGuard`.

### 3.3 Metrics

- `GET /api/metrics` uses `MetricsTokenGuard`: `Authorization: Bearer <METRICS_TOKEN>`, compared with SHA-256 digests and `timingSafeEqual`. When `METRICS_TOKEN` is unset or empty, every request is refused (401).
- The token is read from the environment and is never committed. The config schema (`config/index.ts`) does not declare it yet, so add `METRICS_TOKEN` to the env template in the deployment owner's files.
- What it exports: `MetricsService` has no registered series today, so the output is empty. The API accepts free-form labels, so tenant IDs must never be used as label values. The regression test checks that the output has no tenant, password, secret or token text. This is a guard on today's output, not a proof for future labels.

### 3.4 Health (BLOCKED)

- `src/health/health.controller.ts` is outside the auth owner's files. The summary `GET /api/health` returns Terminus output with `details` for `database`, `redis` and `memory_heap`. On a failed check the redis entry carries the error message, which can include a host and port. Only `/api/health/live` is minimal.
- Owner fix: return `{ status: 'ok' }` or `{ status: 'error' }` with 503, and drop the `details`, `info` and `error` fields. Remove the heap check from the public response. Keep the detail in server logs. The e2e test `GET /api/health returns only status` in `test/auth-public-routes.e2e-spec.ts` fails until this is done.

### 3.5 WebSocket

- The socket.io handshake (`infrastructure/websocket/websocket.gateway.ts`) is not a Nest HTTP route, so the global guard does not apply. The gateway verifies the access token (`auth.token` only; the legacy `?token=` query was removed on 2026-12-31) and checks that the session is open and not revoked. Otherwise it disconnects the client.
- Proof: `test/auth-websocket.e2e-spec.ts` (no token, forged token and revoked session are refused. A valid token is accepted as a control). The test uses the Socket.IO polling transport over HTTP, because no socket client library is installed.
- Risk: the legacy `?token=` query form puts a JWT in the URL. Proxy and access logs can record it. Closed on 2026-12-31: the query form is no longer accepted.

### 3.6 Swagger

- `/docs` (non-production only) is registered on the HTTP adapter, not as a Nest route, so the global guard does not apply. It exposes the API surface, not data. Gating it belongs to `bootstrap.ts`, which is outside this owner's files.

## 4. Tenant isolation (tests)

- `modules/inventory/application/services/tenant-isolation.spec.ts`: two random tenant UUIDs. Fakes filter by tenant the way the repositories and SQL do. Covers products (get, update, list, SKU conflict across tenants), inventory listing, scan (product and cell barcodes), movements, move with a foreign warehouse, move with a foreign item, and adjust with a foreign item. Each case checks that no UPDATE, INSERT or DELETE is issued.
- Limit: these are unit fakes, not PostgreSQL. Composite foreign keys and RLS are not tested here. The `*.pg.spec.ts` files are skipped without a database.

## 5. Residual risks

1. Health summary and readiness still show infrastructure detail (section 3.4, BLOCKED: outside this owner's files).
2. `GET /metrics` depends on `METRICS_TOKEN` being set in each environment. Unset means closed. A leaked token is a full read of the metrics output, so rotate it like a credential.
2a. Local `AuthGuard('jwt')` remains on every controller, so each request runs the JWT strategy (two user lookups, tenant and session) twice. Removing them is an owner decision per module. Global guard order: throttler first, then JWT.
2b. The Redis-backed throttler runs before auth on every request. With Redis down, every route returns 500 (`MaxRetriesPerRequestError`), including public routes. This is availability, not an auth bypass.
2c. The web client connects to the socket with `auth`, and the `?token=` query form was removed on 2026-12-31 (section 3.5).
3. `sync.service.ts` `processOne` maps every error to `RETRY` / `TRANSIENT`. A permission denial for a WORKER OUTBOUND op from the handheld is therefore retried, and `halted` stops the rest of the batch. Owner fix: map `AppException` with status 403 to `REJECTED`. Not changed here (outside ownership).
4. The write-off permission check reads the DB role on every move, which adds one query per move. Acceptable for now.
5. Write-offs have no reason code (section 2).
6. Orders: WORKER can pick and pack (orders owner), and `…/ship` skips write-off without `commandId` (see business process 13/B1). Not changed here.
