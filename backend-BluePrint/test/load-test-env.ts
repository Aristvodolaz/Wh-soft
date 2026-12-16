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
process.env.ENV_FILE = '.env.test';
assertTestDatabase();
