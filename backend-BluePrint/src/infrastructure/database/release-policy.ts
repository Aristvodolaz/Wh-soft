/** TLS options for Postgres. Certificate checks stay on unless an operator turns them off. */
export function databaseSsl(env: {
  DB_SSL?: string;
  DB_SSL_REJECT_UNAUTHORIZED?: string;
}): false | { rejectUnauthorized: boolean } {
  if (env.DB_SSL !== 'true') return false;
  return { rejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED !== 'false' };
}

/** Release images are immutable tags. `latest` is not a rollback target. */
export function assertImageTag(tag: string): void {
  const name = tag.trim();
  if (!name || name.endsWith(':latest') || name === 'latest') {
    throw new Error('Refusing mutable image tag latest. Pin the release to a git sha.');
  }
}

/** Backup and restore must name a database, and must not use the developer database. */
export function assertBackupDatabase(name: string | undefined): string {
  const database = (name ?? '').trim();
  if (!database || database === 'wms_db') {
    throw new Error('Refusing database wms_db. Set DB_NAME to the database you intend to copy.');
  }
  return database;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * Migrations, seeds and tests run through the CLI data source. Refuse any non-loopback
 * host unless the operator opts in with ALLOW_REMOTE_DATABASE=true.
 */
export function assertLocalDataSourceHost(
  host: string,
  env: { ALLOW_REMOTE_DATABASE?: string },
): void {
  const name = host.trim().toLowerCase();
  if (LOOPBACK_HOSTS.has(name) || env.ALLOW_REMOTE_DATABASE === 'true') return;
  throw new Error(
    `Refusing CLI database host "${host}". Only loopback hosts are allowed by default. ` +
      'Set ALLOW_REMOTE_DATABASE=true only for a deliberate, approved operation.',
  );
}
