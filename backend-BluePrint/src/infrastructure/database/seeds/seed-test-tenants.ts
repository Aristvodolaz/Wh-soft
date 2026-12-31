import { QueryRunner } from 'typeorm';

export const TEST_TENANT_SLUGS = ['e2e-tenant-a', 'e2e-tenant-b'] as const;

export async function seedIsolatedTenants(queryRunner: QueryRunner): Promise<string[]> {
  const ids: string[] = [];
  for (const slug of TEST_TENANT_SLUGS) {
    const existing = await queryRunner.query(`SELECT id FROM tenants WHERE slug = $1 LIMIT 1`, [
      slug,
    ]);
    if (existing.length > 0) {
      ids.push(existing[0].id);
      continue;
    }
    const [created] = await queryRunner.query(
      `INSERT INTO tenants (name, slug, plan, max_users, max_warehouses)
       VALUES ($1, $2, 'BUSINESS', 5, 1)
       RETURNING id`,
      [`E2E ${slug}`, slug],
    );
    ids.push(created.id);
  }
  return ids;
}

export async function removeIsolatedTenants(queryRunner: QueryRunner): Promise<void> {
  await queryRunner.query(`DELETE FROM tenants WHERE slug = ANY($1::text[])`, [TEST_TENANT_SLUGS]);
}
