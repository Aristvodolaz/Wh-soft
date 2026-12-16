# Startup commands

Run from the repository root in PowerShell.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev/dev.ps1 setup
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev/dev.ps1 start
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev/dev.ps1 status
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev/dev.ps1 seed
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev/dev.ps1 verify
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev/dev.ps1 stop
```

| Command | What it does |
|---|---|
| setup | Creates the `inventum_app` role, the three databases with markers, and the `.env.*.local` files. Idempotent. Keeps existing passwords. |
| start | Guard check, then starts PostgreSQL 15432 and Redis 6399 if not listening, then backend 3030 (waits for readiness), web 3000 and landing 3001. Records PIDs in `artifacts/local-env/pids.json`. |
| status | Port, health and whether each service is managed by the script. |
| seed | Migrations and existing seed on `inventum_demo`. Re-running leaves row counts unchanged (verified). |
| verify | Captures 42 screenshots (7 screens x 3 sizes x 2 themes) plus login and landing, and records console errors, failed API calls and horizontal overflow. Needs playwright-core in `.tools/playwright`. |
| stop | Stops only the PIDs recorded by `start`. PostgreSQL is stopped with `pg_ctl -m fast`; Redis with its shutdown command. |

Other commands, run from `backend-BluePrint`:
- `node scripts/dev/run-with-env.cjs <development|test|demo> -- <command>`: runs a command with the guard and marker check.
- `node scripts/dev/reset-local-db.cjs development --yes`: drops and recreates the `inventum_dev` schema, then migrates. Development only; without `--yes` it refuses. Refusal paths verified; the reset itself has not been run.

## Setup for a new machine
Set these if the paths differ (defaults are the current machine's):
- `INVENTUM_PG_BIN`, `INVENTUM_PG_DATA`, `INVENTUM_REDIS_DIR`.
- Playwright: `npm i playwright-core@1.52.0` in `.tools/playwright`, and `CHROME_PATH` to a Chromium binary.

The PostgreSQL data directory and Redis build are currently in a session scratch folder (see LOCAL_ENVIRONMENT_RECOVERY.md, risk 1).
