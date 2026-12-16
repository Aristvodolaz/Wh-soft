# Blockers

Status date: 2026-12-16. Branch `feature/adaptive-inventory-platform`.

## B-01 PostgreSQL environment — RESOLVED 2026-12-16 (isolated instance on 127.0.0.1:15432; see TEST_RESULTS.md)
- Docker is not installed. No `psql` or `pg_ctl` on PATH.
- Something accepts TCP connections on 127.0.0.1:5432. The example test settings (`wms_user`) were rejected with SQLSTATE 28P01. The owner, the database contents and the credentials are unknown.
- The example settings point to port 5433, which refuses connections.
- Decision needed: an isolated test database with dedicated credentials, which the user provides. Nothing was created or changed on the server at 5432.

## B-02 No Java runtime (blocks P0-11, P1-08)
- `java` is not on PATH, so Gradle cannot run. Installing a JDK needs approval.

## B-03 Tracked local configuration
- `.claude/settings.local.json` is tracked in the repository root, `landing-BluePrint/` and `web-BluePrint/`. Removing them from the index (`git rm --cached`) changes Git history of the branch and needs approval.

## B-04 Sensitive research material in the working tree (not committed)
- `research/` and `output/` contain lead lists with contact data, outreach letters and a commercial PDF. They are excluded from all commits. Recommended: add ignore rules and move them outside the repository. Needs approval.

## B-05 PICKED semantics (blocks P0-03 completion)
- Business decision: must a PICKED status require the full quantity in `order_picks`, or may it be partial? Current code allows PICKED with no picks.

## B-06 Web Jest configuration (blocks P0-09)
- `web-BluePrint/jest.config.ts` fails to compile (TS2345). Fix is in scope but not yet done.

## B-07 Android security findings from automated review of commit 700f5a16 (open)
- MEDIUM: `scanner/HardwareScannerReceiver.kt` registers the scan receiver with `RECEIVER_EXPORTED` and no permission. Any app can send scan intents. Planned fix: signature-level permission, `setPackage` for vendor broadcasts, `RECEIVER_NOT_EXPORTED` where the vendor allows it.
- MEDIUM: `AndroidManifest.xml` sets `usesCleartextTraffic="true"`. Planned fix: remove it, add `network_security_config.xml` that allows cleartext only for debug builds and the emulator host, and reject non-https base URLs in release builds.
- Status: recorded, not fixed in this wave. Belongs to P0-06 / Workstream B with Android build verification (P0-11).

## B-08 Port 5432 instance (status)
- An unknown PostgreSQL instance on 127.0.0.1:5432 rejected the example credentials (28P01). It was not used, not modified and no database was created on it. The project's isolated instance runs on 15432.
