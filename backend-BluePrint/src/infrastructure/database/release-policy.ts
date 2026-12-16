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
