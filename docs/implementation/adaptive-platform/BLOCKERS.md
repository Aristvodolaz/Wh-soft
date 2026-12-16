# Blockers

Status date: 2026-12-16. Branch `feature/adaptive-inventory-platform`.

## B-01 PostgreSQL environment — RESOLVED
- Isolated PostgreSQL 16.14 on 127.0.0.1:15432 with its own role and data directory (outside the repository). Migrations, contract tests and the upgrade simulation ran there. See TEST_RESULTS.md.
- The unknown instance on 127.0.0.1:5432 was not used, modified or given databases.

## B-02 Java runtime — RESOLVED
- JDK 17 (Amazon Corretto 17.0.16) is used through `JAVA_HOME`. Gradle 9.6 wrapper and AGP run; unit tests and debug/release assembles pass (TEST_RESULTS.md).

## B-03 Tracked local configuration — RESOLVED
- Local settings files removed from the index in commit 53f37ce1; physical files kept.

## B-04 Sensitive research material — RESOLVED
- `research/`, `output/` and `docs/BUSINESS_PLAN_CHECKLIST.md` are gitignored and never committed.

## B-05 PICKED semantics — DECIDED, implementation pending
- Decision (user, 2026-12-16): PICKED means the full required scope was picked. Partial picks are allowed. Shipping reduces stock. A partial shipment must not mark the whole order shipped. Cancellation releases only the remaining reservation. Example: 100 ordered, 40 + 60 picked.
- Not yet implemented. Migration 023 only enforces that a pick line belongs to its order.

## B-06 Web Jest configuration (blocks P0-09)
- `web-BluePrint/jest.config.ts` fails to compile (TS2345). Fix is in scope but not yet done.

## B-07 Android security findings — PARTIALLY REMEDIATED
- Cleartext traffic: FIXED. Release manifest no longer sets `usesCleartextTraffic`; `network_security_config.xml` refuses cleartext in release. A debug-only overlay allows cleartext for 10.0.2.2, localhost and 127.0.0.1. The release build still uses `DEFAULT_API_BASE_URL` (http, emulator host): release users must enter an https base URL, and the emulator default needs a per-build value (open).
- Exported scan receiver: PARTIALLY FIXED. Payloads are now bounded to 512 characters at the trust boundary (`MAX_RAW_VALUE_LENGTH`).
  - Residual risk, accepted for now: the receiver stays `RECEIVER_EXPORTED` because Zebra DataWedge, Honeywell and Urovo deliver scans from their own processes. Any installed app can therefore send a scan broadcast.
  - Consequence is limited: scan handling calls only read endpoints (`GET /inventory/scan`, task lookup). An injected scan cannot change stock, but it can drive lookups and change what is shown.
  - Not done: `RECEIVER_NOT_EXPORTED` for the custom `com.wmsplatform.SCAN_ACTION` would break a DataWedge profile if one uses that action. Needs confirmation from the people who configure the devices before changing it.
