import { config } from 'dotenv';
import { existsSync } from 'fs';
import { resolve } from 'path';

const envFile = process.env.ENV_FILE ?? '.env';
const envPath = resolve(process.cwd(), envFile);

if (existsSync(envPath)) {
  config({ path: envPath, override: Boolean(process.env.ENV_FILE) });
}
