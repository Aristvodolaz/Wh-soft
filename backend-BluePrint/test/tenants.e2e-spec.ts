import { AppDataSource } from '../src/infrastructure/database/data-source';
import {
  removeIsolatedTenants,
  seedIsolatedTenants,
} from '../src/infrastructure/database/seeds/seed-test-tenants';

describe('isolated tenant fixtures', () => {
  beforeAll(async () => {
    await AppDataSource.initialize();
  });

  afterAll(async () => {
    const queryRunner = AppDataSource.createQueryRunner();
    await queryRunner.connect();
    try {
      await removeIsolatedTenants(queryRunner);
    } finally {
      await queryRunner.release();
      await AppDataSource.destroy();
    }
  });

  it('creates two tenants and can remove them', async () => {
    const queryRunner = AppDataSource.createQueryRunner();
    await queryRunner.connect();
    try {
      const ids = await seedIsolatedTenants(queryRunner);
      expect(new Set(ids).size).toBe(2);
      const rows = await queryRunner.query(
        `SELECT slug FROM tenants WHERE slug IN ('e2e-tenant-a', 'e2e-tenant-b') ORDER BY slug`,
      );
      expect(rows.map((row: { slug: string }) => row.slug)).toEqual([
        'e2e-tenant-a',
        'e2e-tenant-b',
      ]);
      await removeIsolatedTenants(queryRunner);
      const left = await queryRunner.query(
        `SELECT id FROM tenants WHERE slug IN ('e2e-tenant-a', 'e2e-tenant-b')`,
      );
      expect(left).toHaveLength(0);
    } finally {
      await queryRunner.release();
    }
  });
});
