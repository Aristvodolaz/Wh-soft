import { config } from 'dotenv';
import { existsSync } from 'fs';
import { resolve } from 'path';
import { assertTestDatabase } from '../src/infrastructure/database/seeds/seed-policy';

const envPath = resolve(process.cwd(), '.env.test');
if (!existsSync(envPath)) {
  throw new Error(
    'Copy .env.test.example to .env.test and start docker compose -f docker-compose.test.yml.',
  );
}

config({ path: envPath, override: true });
// Optional per-run database override (must still end with _test); keeps .env.test untouched.
if (process.env.E2E_DB_NAME) process.env.DB_NAME = process.env.E2E_DB_NAME;
// With an override the file must not be read again: src/load-env.ts would put its DB_NAME back.
process.env.ENV_FILE = process.env.E2E_DB_NAME ? '.env.already-loaded' : '.env.test';
assertTestDatabase();
