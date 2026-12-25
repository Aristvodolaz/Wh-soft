import { Logger } from '@nestjs/common';

type Query = (sql: string) => Promise<any[]>;

/** Row-level security does not apply to a superuser or a BYPASSRLS role: production refuses to run as one. */
export async function checkDatabaseRole(
  query: Query,
  production: boolean,
  log = new Logger('Database'),
): Promise<void> {
  const [role] = await query(
    `SELECT current_user AS name, rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`,
  );
  if (role.bypass) {
    const message = `Database role "${role.name}" bypasses row-level security. Set DB_USER to an ordinary role (see scripts/deploy.ts)`;
    if (production) throw new Error(message);
    log.warn(message);
  }
  const open = await query(
    `SELECT c.relname AS name FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
        AND (c.relname = 'tenants' OR EXISTS (
          SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped))
        AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
      ORDER BY 1`,
  );
  if (open.length)
    log.error(
      `Tables without row-level security: ${open.map((t) => t.name).join(', ')}. Run the migrations`,
    );
}
