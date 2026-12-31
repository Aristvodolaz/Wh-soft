import { Logger } from '@nestjs/common';

type Query = (sql: string) => Promise<any[]>;

/**
 * Row-level security does not hold a superuser or a BYPASSRLS role, and the owner of a table can switch it off.
 * Production refuses to run as any of them, as a member of such a role, or with an unprotected tenant table.
 */
export async function checkDatabaseRole(
  query: Query,
  production: boolean,
  log = new Logger('Database'),
): Promise<void> {
  const [role] = await query(
    `SELECT current_user AS name,
            EXISTS (SELECT 1 FROM pg_roles r
                     WHERE (r.rolsuper OR r.rolbypassrls) AND pg_has_role(current_user, r.oid, 'MEMBER')) AS bypass,
            EXISTS (SELECT 1 FROM pg_class c
                     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
                       AND pg_has_role(current_user, c.relowner, 'MEMBER')) AS owner`,
  );
  if (role.bypass || role.owner) {
    const message = `Database role "${role.name}" ${role.bypass ? 'bypasses row-level security' : 'owns the tables'}. Set DB_USER to an ordinary role (see scripts/deploy.ts)`;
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
  if (open.length) {
    const message = `Tables without row-level security: ${open.map((t) => t.name).join(', ')}. Run the migrations`;
    if (production) throw new Error(message);
    log.error(message);
  }
}
