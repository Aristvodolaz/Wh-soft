// Drops and recreates the public schema of the DEVELOPMENT database only, then applies migrations.
// Refuses unless the database carries its marker and --yes is given. Never used for test or demo.
const { spawnSync } = require('child_process');
const path = require('path');
const { Client } = require('pg');
const { loadLocalEnv, checkLocalEnv, marker } = require('./local-env.cjs');

const [name, flag] = process.argv.slice(2);
const root = path.resolve(__dirname, '..', '..');
if (name !== 'development') { console.error('RESET_REFUSED: only the development database can be reset'); process.exit(2); }
if (flag !== '--yes') { console.error('RESET_REFUSED: pass --yes to confirm (drops all data in inventum_dev)'); process.exit(2); }

(async () => {
  const env = loadLocalEnv(root, name);
  const problems = checkLocalEnv(env, name);
  if (problems.length) { console.error('RESET_REFUSED:', problems.join('; ')); process.exit(2); }
  const c = new Client({ host: env.DB_HOST, port: Number(env.DB_PORT), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME });
  await c.connect();
  const { rows } = await c.query('select shobj_description(oid, $1) as m from pg_database where datname = current_database()', ['pg_database']);
  if (!rows[0] || rows[0].m !== marker(name)) { await c.end(); console.error('RESET_REFUSED: marker mismatch'); process.exit(2); }
  await c.query('drop schema public cascade; create schema public;');
  await c.end();
  console.log(`reset ${env.DB_NAME}: public schema recreated`);
  const r = spawnSync('npm', ['run', 'migration:run'], { shell: true, stdio: 'inherit', env, cwd: path.resolve(__dirname, '..', '..') });
  process.exit(r.status ?? 1);
})().catch((e) => { console.error('RESET_FAILED', e.code || e.message); process.exit(1); });
