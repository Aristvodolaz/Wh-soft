# Adaptive platform: local infrastructure for tests

Scope: local development and E2E only. Nothing here is production infrastructure, and it does not establish production readiness.

## Services on this machine

| Service | Endpoint | Version | Owner / state |
|---|---|---|---|
| PostgreSQL test instance | 127.0.0.1:15432, role `inventum_test` | PostgreSQL 16.14 | Existing isolated test instance. Used for the backup/restore check. |
| Redis (test) | 127.0.0.1:6399, `requirepass` set | Redis 7.4.12 (official source build) | Started for E2E. Built in user space, nothing installed. |
| PostgreSQL 17 service | 5432 | 17.x | Not part of this work. Do not use. |
| Port 5433 | - | - | Not part of this work. Do not use. |

Port 6399 is the value in `backend-BluePrint/.env.test` (`REDIS_PORT=6399`, gitignored, user-owned). The backend example file and CI use 6380 with no password, and docker-compose uses 6379. These are different configurations.

## Redis

### Why a source build
- No `redis-server` on PATH, no Windows service, no Docker or Podman.
- WSL Ubuntu 24.04 is installed (stopped at first check). It already had `gcc` 13.3.0 and `make`.
- The official Redis Windows binary does not exist. The project pins `redis:7-alpine`, so Redis 7.4.12 was built from the official source tarball inside WSL. No `make install`, no apt, no system change.

### Files (all outside the repository)
All under `D:\Temp\claude\s\491663598037\scratchpad\infra\redis\`:
- `redis-7.4.12.tar.gz`: official download, see checksum table in `BACKUP_RESTORE.md`.
- `src-extract\redis-7.4.12\src\redis-server` and `redis-cli`: built with `make -j4 BUILD_TLS=no MALLOC=libc`.
- `start-redis.sh`: generates the config and starts the server. `stop` shuts it down.
- `redis.conf`: generated. `bind 127.0.0.1`, `port 6399`, `protected-mode yes`, includes `redis-auth.conf`, `save ""`, `appendonly no`.
- `redis-auth.conf`: `requirepass <generated>`. The value was generated once inside WSL and is never printed. Do not copy it into the repository.
- `data\` and `run\`: working directory and logs.
- `cli-check.sh`, `verify-redis.cjs`, `e2e-connect-check.cjs`: checks. They read the password from the file.

### Start
From PowerShell (WSL paths via `/mnt/d/...`):

```powershell
wsl -d Ubuntu -- sh /mnt/d/Temp/claude/s/491663598037/scratchpad/infra/redis/start-redis.sh
```

Then keep the server process attached to a hidden `wsl.exe` session. A plain `nohup` inside a short WSL call was killed when the call returned:

```powershell
Start-Process -FilePath wsl.exe -ArgumentList '-d','Ubuntu','--','/mnt/d/Temp/claude/s/491663598037/scratchpad/infra/redis/src-extract/redis-7.4.12/src/redis-server','/mnt/d/Temp/claude/s/491663598037/scratchpad/infra/redis/redis.conf' -WindowStyle Hidden -PassThru
```

Check: `Get-NetTCPConnection -LocalPort 6399 -State Listen`.

### Stop
```powershell
wsl -d Ubuntu -- sh /mnt/d/Temp/claude/s/491663598037/scratchpad/infra/redis/start-redis.sh stop
```

### Verify
- `wsl -d Ubuntu -- sh /mnt/d/Temp/claude/s/491663598037/scratchpad/infra/redis/cli-check.sh`: PING, SET PX, INCR, PEXPIRE, PTTL, DEL with `redis-cli`.
- `node D:\Temp\claude\s\491663598037\scratchpad\infra\redis\verify-redis.cjs`: same sequence through the backend's `ioredis` (`node_modules` of `backend-BluePrint`), plus an unauthenticated refusal check.

### Result of verification
- `verify-redis.cjs`: `VERIFY_RESULT=PASS`, `info_version` 7.4.12, `PING` PONG, `INCR` 1 then 2, `PTTL` after `PEXPIRE` 29999 ms.
- `cli-check.sh`: PONG, OK, 1, 1, 19991, 2.
- Unauthenticated connection: refused with `NOAUTH`.

## E2E connection status: NOT CONNECTING AS CONFIGURED

`backend-BluePrint/.env.test` has `REDIS_HOST=127.0.0.1`, `REDIS_PORT=6399`, and an **empty** `REDIS_PASSWORD`. The server requires a password, so the E2E run is rejected with `NOAUTH`. The backend's `RedisModule` reads `REDIS_PASSWORD` and sends it on connect.

Result of `e2e-connect-check.cjs`:
- with the `.env.test` values as written: `FAILED (NOAUTH)`
- same host and port with the generated password: `PONG`

To make E2E connect, the owner of `.env.test` sets `REDIS_PASSWORD` to the value of `requirepass` in `redis-auth.conf`. This file is gitignored (`.env.test` is covered by `.gitignore`), so the value stays out of version control. This step was not done here: `.env.test` is user-owned and outside this task's file ownership. The alternative is to remove `requirepass` for local-only use, which is a config change and not made here.

E2E test code was not changed and E2E suites were not run, because they would use the user's `.env.test` database settings.

## PostgreSQL client tools (no system install)
- EnterpriseDB Windows binaries, PostgreSQL 16.14-1, extracted only `pgsql/bin` to `D:\Temp\claude\s\491663598037\scratchpad\infra\pg\extract\pgsql\bin`.
- `pg_dump`, `pg_restore`, `psql` all report `16.14`.
- Source URL, archive size and SHA256 are in `BACKUP_RESTORE.md`.
- Connection credentials come from `scratchpad\pg-test.pw` through the `PGPASSWORD` environment variable only.

## Migrations and test databases used
- `inventum_backup_src_test`: created for this task, migrated by the project's own TypeORM migrations (25 applied), filled with synthetic rows.
- `inventum_restore_infra_test`: created for this task as the restore target.
- `inventum_restore_test`: already existed on the server and was not modified. The restore uses the `_infra_` name instead.
- `inventum_migration_test`, `inventum_e2e_test`, `inventum_upgrade_test`, `inventum_mig023_test`: existing, not touched.

## Migration command note
`npm run migration:run:test` loads `backend-BluePrint/.env.test` with `override: true`. That file points to `inventum_migration_test`, so it cannot be used to target another database. The migration was run with `npm run migration:run` and the DB variables set in the environment. `data-source.ts` loads `.env` without overriding existing variables, so the environment values were used. `APP_ENV=test` and `DB_NAME` ending in `_test` satisfy the test-database guard.

## Known limits
- Redis 7.4.12 is the official build of the project's Redis 7 line. The project image is `redis:7-alpine` (a 7.x release), so the minor version may differ.
- The server runs only while the hidden `wsl.exe` session exists. A reboot stops it.
- Nothing was pushed or deployed.
