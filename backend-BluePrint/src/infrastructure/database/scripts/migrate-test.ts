import { config } from 'dotenv';
import { existsSync } from 'fs';
import { resolve } from 'path';
import { assertTestDatabase } from '../seeds/seed-policy';

async function migrateTestDatabase(): Promise<void> {
  const envPath = resolve(process.cwd(), '.env.test');
  if (!existsSync(envPath)) {
    throw new Error('Copy .env.test.example to .env.test before migrating the test database.');
  }
  config({ path: envPath, override: true });
  process.env.ENV_FILE = '.env.test';
  assertTestDatabase();

  const { AppDataSource } = await import('../data-source');
  await AppDataSource.initialize();
  try {
    const migrations = await AppDataSource.runMigrations();
    console.log(`[Test DB] Applied ${migrations.length} migrations to ${process.env.DB_NAME}.`);
  } finally {
    await AppDataSource.destroy();
  }
}

migrateTestDatabase().catch((error: unknown) => {
  console.error('[Test DB] Migration failed:', error);
  process.exit(1);
});
