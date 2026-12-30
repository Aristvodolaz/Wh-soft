/**
 * Prepares the database for a release: migrations, row-level security, and the role of the API.
 *
 *   DB_OWNER_USER / DB_OWNER_PASSWORD  owner of the tables; must be allowed to create roles
 *   DB_USER / DB_PASSWORD              role of the API; created or updated here, data access only
 *
 * The API must not run as the owner: row-level security does not hold a superuser, and an owner can drop it.
 * Run it before each API start: node dist/infrastructure/database/scripts/deploy.js
 */
import '../../../load-env';
import * as Joi from 'joi';
import { validationSchema } from '../../../config';

/** Besides the pools: the daily copy with its trial restore, this script, and a person with psql. */
const OTHER_CONNECTIONS = 5;

/** Refuses settings with which PostgreSQL would run out of connections in the middle of a shift. */
export function assertConnectionsFit(env: NodeJS.ProcessEnv, allowed: number): void {
  const [workers, pool]: number[] = ['APP_WORKERS', 'DB_POOL_MAX'].map((name) =>
    Joi.attempt(env[name], validationSchema.extract(name).label(name)),
  );
  // Each process also holds one connection that listens for events.
  const needed = workers * (pool + 1) + OTHER_CONNECTIONS;
  if (needed <= allowed) return;
  const fits = Math.floor((allowed - OTHER_CONNECTIONS) / workers) - 1;
  throw new Error(
    `PostgreSQL не хватит соединений: APP_WORKERS=${workers} × (DB_POOL_MAX=${pool} + 1) + ${OTHER_CONNECTIONS} = ${needed}, ` +
      `а доступно ${allowed}. ${fits >= 2 ? `Укажите в .env DB_POOL_MAX не больше ${fits}` : 'Уменьшите в .env APP_WORKERS'}`,
  );
}

export async function deploy(): Promise<void> {
  const { DB_USER: user, DB_PASSWORD: password, DB_OWNER_USER: owner } = process.env;
  if (!owner || !user || !password)
    throw new Error('DB_OWNER_USER, DB_USER and DB_PASSWORD are required');
  if (owner === user) throw new Error('DB_USER must differ from DB_OWNER_USER');

  // Imported after the environment is loaded.
  const { AppDataSource } = await import('../data-source');
  await AppDataSource.initialize();
  try {
    const [{ allowed }] = await AppDataSource.query(
      `SELECT current_setting('max_connections')::int - current_setting('superuser_reserved_connections')::int
              - coalesce(current_setting('reserved_connections', true)::int, 0) AS allowed`,
    );
    assertConnectionsFit(process.env, allowed);

    const applied = await AppDataSource.runMigrations();
    console.log(`[deploy] migrations applied: ${applied.length}`);

    await AppDataSource.transaction(async (m) => {
      // Two releases started together must not create the role twice.
      await m.query(`SELECT pg_advisory_xact_lock(hashtext('inventum:deploy'))`);
      await m.query(`SELECT app_protect_tenant_tables()`);
      const [{ role, secret, db, privileged }] = await m.query(
        `SELECT quote_ident($1) AS role, quote_literal($2) AS secret, quote_ident(current_database()) AS db,
                (SELECT rolsuper OR rolbypassrls OR rolcreaterole FROM pg_roles WHERE rolname = $1) AS privileged`,
        [user, password],
      );
      if (privileged) throw new Error(`Role "${user}" is privileged. Name another role in DB_USER`);
      await m.query(
        `${privileged === null ? 'CREATE' : 'ALTER'} ROLE ${role} LOGIN PASSWORD ${secret}`,
      );
      await m.query(`GRANT CONNECT ON DATABASE ${db} TO ${role}`);
      await m.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
      await m.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${role}`,
      );
      await m.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${role}`);
      await m.query(`REVOKE INSERT, UPDATE, DELETE ON typeorm_migrations FROM ${role}`);
      await m.query(`REVOKE UPDATE, DELETE ON platform_audit_log FROM ${role}`); // append-only
    });
    console.log(`[deploy] role ${user} is ready`);
  } finally {
    await AppDataSource.destroy();
  }
}

if (require.main === module) {
  deploy().catch((error: Error) => {
    console.error('[deploy] failed:', error.message);
    process.exit(1);
  });
}
