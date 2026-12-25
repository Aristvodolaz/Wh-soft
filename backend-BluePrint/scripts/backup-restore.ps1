# Prints backup, restore, and application rollback commands.
# Refuses the developer database wms_db. Does not connect unless -Execute is set,
# and then only for a name that ends with _test.
param(
  [ValidateSet('backup', 'restore', 'rollback')]
  [string]$Action = 'backup',
  [string]$Database = $env:DB_NAME,
  [string]$File = 'wms-backup.dump',
  [string]$Image = $env:RELEASE_IMAGE,
  [switch]$Execute
)

if (-not $Database -or $Database -eq 'wms_db') {
  throw 'Refusing database wms_db. Set DB_NAME to the database you intend to copy.'
}

# Row-level security also binds the owner of the tables: app.system lets the copy see every organization.
$system = "`$env:PGOPTIONS = '-c app.system=on'; "
$dump = "${system}pg_dump --enable-row-security -h `$env:DB_HOST -p `$env:DB_PORT -U `$env:DB_OWNER_USER -d $Database -Fc -f $File"
$restore = "${system}pg_restore --enable-row-security -h `$env:DB_HOST -p `$env:DB_PORT -U `$env:DB_OWNER_USER -d $Database --clean --if-exists $File"
$migrate = 'node ./node_modules/typeorm/cli.js -d dist/infrastructure/database/data-source.js migration:run'
$revert = 'node ./node_modules/typeorm/cli.js -d dist/infrastructure/database/data-source.js migration:revert'

switch ($Action) {
  'backup' { Write-Output $dump }
  'restore' { Write-Output $restore }
  'rollback' {
    if (-not $Image -or $Image.EndsWith(':latest') -or $Image -eq 'latest') {
      throw 'Refusing mutable image tag latest. Pin RELEASE_IMAGE to a git sha.'
    }
    Write-Output "Deploy the previous image $Image. Then, if that image expects the prior schema:"
    Write-Output $revert
  }
}

Write-Output "Run migrations in a job before rollout: $migrate"
if ($Execute) {
  if (-not $Database.EndsWith('_test')) { throw 'Refusing to execute against a database whose name does not end with _test.' }
  throw 'Execute is not wired to a database in this script. Run the printed command yourself.'
}
