# Local environment recovery

Date: 2026-12-16. Goal: recover the isolated development environment without production credentials.

## What was found
- PostgreSQL 16.14 cluster still running on 127.0.0.1:15432, owned by this project (role `inventum_test`, databases `inventum_*`). Binaries: `@embedded-postgres/windows-x64` in a session scratch folder. Data directory: a session scratch folder. Recovered as-is, not recreated.
- Redis 7.4.12 built from source in WSL, configured for 127.0.0.1:6399 with a password. It was not running. Started with its documented command.
- The PostgreSQL 17 service on 5432 is unrelated and was not used. The remote host in `.env` (`155.212.216.148`) did not answer from this machine (timeout). Nothing was changed on it.
- The earlier attempt with `wms_user` failed because that role does not exist locally with the password in `.env`. No password was guessed or changed.

## What was done
1. Verified the recovered cluster: version 16.14, database list, role privileges (superuser, used only for setup).
2. Created role `inventum_app` (non-superuser, no CREATEDB, no CREATEROLE). Created `inventum_dev`, `inventum_test` and `inventum_demo` owned by that role, each with a marker comment.
3. Wrote `.env.development.local`, `.env.test.local` and `.env.demo.local` (gitignored). Secrets are not printed or recorded in docs.
4. Added the guard (`local-env.cjs`, `run-with-env.cjs`) with 5 unit tests passing. Runtime refusals confirmed for a remote host, port 5432, and a foreign database name.
5. Applied migrations to `inventum_dev` and `inventum_demo`; the latest is `1710000000026` (26 migration files, the previous docs said 024).
6. Seeded `inventum_demo` with the existing seed. Re-seeding left counts unchanged.
7. Started the backend under the demo database on 3030. Health `/api/health/ready` returns database up and Redis connected.
8. Started web on 3000 and landing on 3001. Both respond 200.
9. Signed in through the browser (synthetic demo account), then captured screens with `dev.ps1 verify`.
10. Wrote the startup script `scripts/dev/dev.ps1` and tested `setup`, `start`, `status`, `stop`, `seed`, `verify`. Tested `reset` refusal paths only; the reset itself has not been run.

## Verification results
| Check | Result |
|---|---|
| PostgreSQL connection with app role | OK (run through the guard) |
| Redis PING with auth | PONG |
| Backend readiness | 200, database up, Redis connected |
| Web login page | 200 |
| Landing | 200 |
| Authentication with synthetic demo account | Login 200 through UI and API |
| Representative API reads (warehouses, products, orders, tasks, inventory, sync/pull, analytics dashboard) | All 200 in the browser network log |
| Screens, 3 sizes x 2 themes | 42 captured; no console errors, no API errors 4xx/5xx, no horizontal page overflow |
| Login and landing, 3 sizes x 2 themes | 6 + 6 captured; no page errors |
| Production infrastructure | Not contacted. The remote host was probed only by a TCP check (timeout). |

Evidence: `artifacts/local-verification/` (gitignored), with `results.json`.

## Problems found in the screenshots (not fixed in this pass)
1. **Dark theme, KPI and card text.** `KpiCard` renders the value with `text-neutral-900` and no dark variant, and the dashboard block titles are the same. In dark mode the numbers and titles are almost invisible (`web-BluePrint/src/shared/ui/kpi-card.tsx`). The automated check does not detect contrast, so this is only found by looking.
2. **Products table on a 375 px screen** scrolls inside its card. Columns are cut off without any cue. Check whether that is the intended mobile pattern.
3. **Settings page** shows only a placeholder card ("Настройки системы").
4. **Dashboard orders chart** is empty for the last 7 days because the seeded orders are older. This is data, not a bug.
5. **Super-admin tenant** `wms-demo` has no operational data, so its dashboard is empty. This is a seed gap.

## Risks
1. The PostgreSQL data directory and the Redis build are in a session scratch folder (`...\scratchpad\`). Scratch folders can be cleared by a reboot or cleanup. Moving them to a project-owned folder (for example `.local-infra\`, gitignored) needs a stop, a copy and a start. Not done yet; needs your decision.
2. The seed's demo passwords are the same for all demo accounts. They are only safe because the database is local and synthetic.
3. The guard's checks are on configuration and markers. They do not prove the process was not started by hand with other variables. `dev.ps1 start` always builds the environment from the files.

## Not done in this pass
- Storybook (not installed; DS-P1-06).
- Figma, Storybook and Graphify MCP integrations. Playwright MCP is not connected in this session; screenshots were taken with `playwright-core` (from `.tools/`) through the existing Chromium.
- Adaptive MICRO, BUSINESS and WMS profiles (not implemented; see DEMO_DATA.md).
- The backlog items beyond environment recovery (P0 security, inventory integrity, tenant isolation and the rest of section 14 of the mission). These need separate work.
