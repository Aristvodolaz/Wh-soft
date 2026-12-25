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
// Migrations need the owner of the tables. When the API runs as a separate role, DB_OWNER_* name the owner.
const username = process.env.DB_OWNER_USER || process.env.DB_USER;
const password = process.env.DB_OWNER_USER
  ? process.env.DB_OWNER_PASSWORD
  : process.env.DB_PASSWORD;
if (!username) throw new Error('DB_USER is required');
if (!password)
  throw new Error(`${process.env.DB_OWNER_USER ? 'DB_OWNER_PASSWORD' : 'DB_PASSWORD'} is required`);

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
  username,
  password,
  database: process.env.DB_NAME ?? 'wms_db',
  ssl: databaseSsl(process.env),
  entities: [path.resolve(__dirname, '../../**/*.entity{.ts,.js}')],
  migrations: [path.resolve(__dirname, './migrations/*{.ts,.js}')],
  migrationsTableName: 'typeorm_migrations',
  synchronize: false,
  logging: process.env.APP_ENV === 'development',
  extra: { options: '-c app.system=on' }, // operator tools work across organisations (row-level security)
});
