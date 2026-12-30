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

export async function deploy(): Promise<void> {
  const { DB_USER: user, DB_PASSWORD: password, DB_OWNER_USER: owner } = process.env;
  if (!owner || !user || !password)
    throw new Error('DB_OWNER_USER, DB_USER and DB_PASSWORD are required');
  if (owner === user) throw new Error('DB_USER must differ from DB_OWNER_USER');

  // Imported after the environment is loaded.
  const { AppDataSource } = await import('../data-source');
  await AppDataSource.initialize();
  try {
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
