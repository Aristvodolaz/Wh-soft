import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';
import { runReconcile, OpenedDatabase, ReconcileDeps } from './reconcile-cli';

/** Entry point. Dry-run is the default; apply needs --apply, --plan, --confirm <tenant>. */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const localEnv = require('../../../../scripts/dev/local-env.cjs') as {
  ENVIRONMENTS: Record<string, { file: string; appEnv: string }>;
  parseEnvFile(text: string): Record<string, string>;
};

const deps: ReconcileDeps = {
  loadFileEnv(envName) {
    const spec = localEnv.ENVIRONMENTS[envName];
    if (!spec) throw new Error(`unknown environment "${envName}"`);
    const envFile = spec.file;
    // File values only: the same values the data source will load, so validation matches the connection.
    const env = localEnv.parseEnvFile(readFileSync(resolve(process.cwd(), envFile), 'utf8'));
    return { envFile, env };
  },
  readPlan: (path) => JSON.parse(readFileSync(path, 'utf8')),
  async openDatabase(envFile): Promise<OpenedDatabase> {
    process.env.ENV_FILE = envFile;
    const { AppDataSource } = await import('../data-source');
    await AppDataSource.initialize();
    return {
      sql: { query: (text, params) => AppDataSource.query(text, params) as Promise<unknown[]> },
      async identity() {
        const rows = (await AppDataSource.query(
          `SELECT current_database() AS database, inet_server_port() AS port,
                  shobj_description(oid, 'pg_database') AS comment
           FROM pg_database WHERE datname = current_database()`,
        )) as Array<{ database: string; port: number; comment: string | null }>;
        return { database: rows[0].database, port: Number(rows[0].port), comment: rows[0].comment };
      },
      async transaction(work) {
        const runner = AppDataSource.createQueryRunner();
        await runner.connect();
        await runner.startTransaction();
        try {
          const result = await work({ query: (t, p) => runner.query(t, p) as Promise<unknown[]> });
          await runner.commitTransaction();
          return result;
        } catch (error) {
          await runner.rollbackTransaction();
          throw error;
        } finally {
          await runner.release();
        }
      },
      close: () => AppDataSource.destroy(),
    };
  },
  writeFile: (path, text) => writeFileSync(path, text),
  now: () => new Date(),
  out: (text) => process.stdout.write(text + '\n'),
};

runReconcile(process.argv.slice(2), deps).catch((error: unknown) => {
  process.stderr.write(`[reconcile] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
