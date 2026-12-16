import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { assertLocalDataSourceHost, databaseSsl } from './release-policy';
import * as dotenv from 'dotenv';
import * as path from 'path';

// Load .env for CLI usage (migration:generate, migration:run, etc.)
const envFile = process.env.ENV_FILE ?? '.env';
dotenv.config({
  path: path.resolve(process.cwd(), envFile),
  override: Boolean(process.env.ENV_FILE),
});

assertLocalDataSourceHost(process.env.DB_HOST ?? 'localhost', process.env);

// Credentials come only from the environment; there are no built-in defaults.
for (const key of ['DB_USER', 'DB_PASSWORD'] as const) {
  if (!process.env[key]) throw new Error(`${key} is required`);
}

/**
 * TypeORM DataSource for CLI operations.
 * Used by: npm run migration:generate / migration:run / migration:revert
 *
 * Import this in typeorm CLI via nest-cli.json or package.json scripts.
 */
export const AppDataSource = new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST ?? 'localhost',
  port: parseInt(process.env.DB_PORT ?? '5432', 10),
  username: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME ?? 'wms_db',
  ssl: databaseSsl(process.env),
  entities: [path.resolve(__dirname, '../../**/*.entity{.ts,.js}')],
  migrations: [path.resolve(__dirname, './migrations/*{.ts,.js}')],
  migrationsTableName: 'typeorm_migrations',
  synchronize: false,
  logging: process.env.APP_ENV === 'development',
});
