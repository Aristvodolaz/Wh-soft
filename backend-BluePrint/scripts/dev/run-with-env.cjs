// Usage: node scripts/dev/run-with-env.cjs <development|test|demo> -- <command...>
// Refuses to run unless the env file passes the guard AND the database carries this environment's marker.
const { spawn } = require('child_process');
const path = require('path');
const { Client } = require('pg');
const { loadLocalEnv, checkLocalEnv, marker } = require('./local-env.cjs');

const root = path.resolve(__dirname, '..', '..');
const [name, sep, ...command] = process.argv.slice(2);
if (!name || sep !== '--' || command.length === 0) {
  console.error('usage: run-with-env.cjs <development|test|demo> -- <command...>');
  process.exit(2);
}

(async () => {
  const env = loadLocalEnv(root, name);
  const problems = checkLocalEnv(env, name);
  if (problems.length) { console.error('GUARD_REFUSED:', problems.join('; ')); process.exit(2); }

  const c = new Client({ host: env.DB_HOST, port: Number(env.DB_PORT), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME, connectionTimeoutMillis: 5000 });
  await c.connect();
  const { rows } = await c.query('select shobj_description(oid, $1) as m from pg_database where datname = current_database()', ['pg_database']);
  await c.end();
  if (!rows[0] || rows[0].m !== marker(name)) { console.error(`GUARD_REFUSED: database ${env.DB_NAME} does not carry marker ${marker(name)}`); process.exit(2); }

  const child = spawn(command.join(' '), { shell: true, env, stdio: 'inherit', cwd: path.resolve(__dirname, '..', '..') });
  child.on('exit', (code) => process.exit(code ?? 1));
})().catch((e) => { console.error('GUARD_ERROR', e.code || e.message); process.exit(2); });
