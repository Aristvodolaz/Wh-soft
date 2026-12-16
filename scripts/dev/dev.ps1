<#
Local development environment for INVENTUM. Isolated from production and from unrelated services.
Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/dev/dev.ps1 <setup|start|stop|status|seed|reset|verify>
Only processes recorded in artifacts/local-env/pids.json are ever stopped by this script.
#>
param([Parameter(Mandatory = $true)][ValidateSet('setup','start','stop','status','seed','reset','verify')][string]$Command)

$ErrorActionPreference = 'Stop'
$Root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$Backend = Join-Path $Root 'backend-BluePrint'
$Web = Join-Path $Root 'web-BluePrint'
$Landing = Join-Path $Root 'landing-BluePrint'
$StateDir = Join-Path $Root 'artifacts\local-env'
$PidFile = Join-Path $StateDir 'pids.json'
# Project-owned PostgreSQL 16 cluster (embedded binaries) and Redis 7.4 (WSL build). See docs/development/LOCAL_DEVELOPMENT.md.
$PgBin = $env:INVENTUM_PG_BIN
if (-not $PgBin) { $PgBin = 'D:\Temp\claude\s\491663598037\scratchpad\pgtool\node_modules\@embedded-postgres\windows-x64\native\bin' }
$PgData = $env:INVENTUM_PG_DATA
if (-not $PgData) { $PgData = 'D:\Temp\claude\s\491663598037\scratchpad\pgdata16' }
$RedisDir = $env:INVENTUM_REDIS_DIR
if (-not $RedisDir) { $RedisDir = 'D:\Temp\claude\s\491663598037\scratchpad\infra\redis' }

function Test-Port([int]$Port) {
  return [bool](Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
}
function Read-Pids { if (Test-Path $PidFile) { return @(Get-Content $PidFile -Raw | ConvertFrom-Json) } return @() }
function Save-Pids($entries) {
  New-Item -ItemType Directory -Force -Path $StateDir | Out-Null
  ConvertTo-Json -InputObject @($entries) -Depth 4 | Set-Content -Path $PidFile -Encoding UTF8
}
function Stop-Tree([int]$Id) {
  Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $Id } | ForEach-Object { Stop-Tree $_.ProcessId }
  Stop-Process -Id $Id -Force -ErrorAction SilentlyContinue
}
function Wait-Http([string]$Url, [int]$Seconds = 120) {
  $deadline = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $deadline) {
    try { $r = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 5; if ($r.StatusCode -eq 200) { return $true } } catch {}
    Start-Sleep -Seconds 3
  }
  return $false
}
function Invoke-Node([string]$Dir, [string[]]$NodeArgs) {
  Push-Location $Dir
  try { & node @NodeArgs; if ($LASTEXITCODE -ne 0) { throw "node $($NodeArgs -join ' ') failed ($LASTEXITCODE)" } }
  finally { Pop-Location }
}

switch ($Command) {
  'setup' {
    Invoke-Node $Backend @('scripts/dev/setup-local-db.cjs')
    Invoke-Node $Backend @('--test', 'scripts/dev/local-env.test.cjs')
  }
  'start' {
    $entries = [System.Collections.ArrayList]@()

    # 2. PostgreSQL (project cluster on 15432)
    if (-not (Test-Port 15432)) {
      $p = Start-Process -FilePath (Join-Path $PgBin 'postgres.exe') -ArgumentList @('-D', $PgData, '-p', '15432', '-h', '127.0.0.1') -WindowStyle Hidden -PassThru
      [void]$entries.Add(@{ name = 'postgres'; pid = $p.Id })
    }
    # 3. Redis (project build in WSL, 6399)
    if (-not (Test-Port 6399)) {
      $p = Start-Process -FilePath 'wsl.exe' -ArgumentList @('-d', 'Ubuntu', '--', "/mnt/d/Temp/claude/s/491663598037/scratchpad/infra/redis/src-extract/redis-7.4.12/src/redis-server", "/mnt/d/Temp/claude/s/491663598037/scratchpad/infra/redis/redis.conf") -WindowStyle Hidden -PassThru
      [void]$entries.Add(@{ name = 'redis'; pid = $p.Id })
    }
    Start-Sleep -Seconds 4

    # 4. Guard runs now that the project databases can be reached: env valid and markers present
    Invoke-Node $Backend @('scripts/dev/run-with-env.cjs', 'demo', '--', 'echo', 'guard-ok')

    # 5. Backend on 3030 under the demo database
    $env:APP_PORT = '3030'
    $p = Start-Process -FilePath 'node' -ArgumentList @('scripts/dev/run-with-env.cjs', 'demo', '--', 'npm run start:dev') -WorkingDirectory $Backend -WindowStyle Hidden -PassThru
    [void]$entries.Add(@{ name = 'backend'; pid = $p.Id })
    Remove-Item Env:APP_PORT
    if (-not (Wait-Http 'http://127.0.0.1:3030/api/health/ready')) { throw 'backend did not become ready' }

    # 6. Web on 3000 and landing on 3001
    $env:NEXT_PUBLIC_API_URL = 'http://localhost:3030/api/v1'
    $p = Start-Process -FilePath 'npm.cmd' -ArgumentList @('run', 'dev', '--', '-p', '3000') -WorkingDirectory $Web -WindowStyle Hidden -PassThru
    [void]$entries.Add(@{ name = 'web'; pid = $p.Id })
    Remove-Item Env:NEXT_PUBLIC_API_URL
    $p = Start-Process -FilePath 'npm.cmd' -ArgumentList @('run', 'dev', '--', '-p', '3001') -WorkingDirectory $Landing -WindowStyle Hidden -PassThru
    [void]$entries.Add(@{ name = 'landing'; pid = $p.Id })

    Save-Pids $entries
    if (-not (Wait-Http 'http://127.0.0.1:3000/login')) { throw 'web did not become ready' }
    Write-Output 'started; run dev.ps1 status'
  }
  'stop' {
    $entries = Read-Pids
    [array]::Reverse($entries)
    foreach ($e in $entries) {
      if ($e.name -eq 'postgres') {
        & (Join-Path $PgBin 'pg_ctl.exe') stop -D $PgData -m fast 2>$null
      } elseif ($e.name -eq 'redis') {
        & wsl.exe -d Ubuntu -- sh /mnt/d/Temp/claude/s/491663598037/scratchpad/infra/redis/start-redis.sh stop 2>$null
      }
      Stop-Tree ([int]$e.pid)
      Write-Output "stopped $($e.name) (recorded pid $($e.pid))"
    }
    if (Test-Path $PidFile) { Remove-Item $PidFile }
  }
  'status' {
    $owned = @{}
    foreach ($e in (Read-Pids)) { $owned[$e.name] = $e.pid }
    $rows = @(
      @{ svc = 'postgres 16 (project)'; port = 15432; probe = $null },
      @{ svc = 'redis 7.4 (project)';   port = 6399;  probe = $null },
      @{ svc = 'backend';               port = 3030;  probe = 'http://127.0.0.1:3030/api/health/ready' },
      @{ svc = 'web';                   port = 3000;  probe = 'http://127.0.0.1:3000/login' },
      @{ svc = 'landing';               port = 3001;  probe = 'http://127.0.0.1:3001/' }
    )
    foreach ($r in $rows) {
      $listen = Test-Port $r.port
      $ok = if ($r.probe) { try { (Invoke-WebRequest -Uri $r.probe -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200 } catch { $false } } else { $listen }
      $key = ($r.svc -split ' ')[0]
      $managed = if ($owned.ContainsKey($key)) { "managed pid $($owned[$key])" } else { 'not managed by this script' }
      Write-Output ('{0,-22} port {1,-6} listening={2,-5} healthy={3,-5} {4}' -f $r.svc, $r.port, $listen, $ok, $managed)
    }
  }
  'seed' {
    Invoke-Node $Backend @('scripts/dev/run-with-env.cjs', 'demo', '--', 'npm run migration:run')
    Invoke-Node $Backend @('scripts/dev/run-with-env.cjs', 'demo', '--', 'npm run db:seed')
  }
  'reset' {
    # Only the development database can be reset, and only with explicit confirmation.
    Invoke-Node $Backend @('scripts/dev/reset-local-db.cjs', 'development', '--yes')
  }
  'verify' {
    Invoke-Node $Web @('scripts/dev/verify-screens.cjs')
  }
}
