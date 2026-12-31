// One command for the whole measurement: prepares a throwaway database, starts the built API, runs measure.cjs, stops it.
//   npx nest build && ENV_FILE=<file> node scripts/dev/measure-stand.cjs
// The env file is an ordinary production one (see .env.example) with a LOCAL database whose name contains "test":
//   DB_OWNER_USER / DB_OWNER_PASSWORD   creates the ordinary role DB_USER, as scripts/deploy.ts does on a real server
//   APP_ENV=production, APP_WORKERS, DB_POOL_MAX, REDIS_*, THROTTLE_TTL and THROTTLE_LIMIT at their working values
//   MEASURE_PASSWORD                    any password for the 50 test users
// The database must exist: an empty one is migrated and filled, a filled one is used as it is.
// Other MEASURE_* variables are described in measure.cjs. API log: <MEASURE_OUT>.api.log
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { config } = require('dotenv');
const { Client } = require('pg');

if (!process.env.ENV_FILE) throw new Error('Set ENV_FILE');
const envFile = path.resolve(process.env.ENV_FILE);
// Variables of the command line win over the file, so one file serves runs with different settings.
const env = { ...config({ path: envFile, processEnv: {} }).parsed, ...process.env, NODE_ENV: 'production' };
delete env.ENV_FILE; // load-env would let the file win again
if (!['127.0.0.1', 'localhost'].includes(env.DB_HOST)) throw new Error('Only a local database may be measured');
if (!/test/.test(env.DB_NAME ?? '')) throw new Error('DB_NAME must contain "test"');

const root = path.resolve(__dirname, '../..');
const dist = path.resolve(env.MEASURE_DIST ?? path.join(root, 'dist'));
const out = path.resolve(env.MEASURE_OUT ?? path.join(root, `logs/measure-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}`));

function run(file, extra) {
  const { status } = spawnSync(process.execPath, [file], { cwd: root, env: { ...env, ...extra }, stdio: 'inherit' });
  if (status !== 0) throw new Error(`${path.basename(file)} failed (${status})`);
}
const healthy = () => new Promise((resolve) => {
  http.get(`http://127.0.0.1:${env.APP_PORT}/api/health`, (res) => { res.resume(); resolve(res.statusCode === 200); }).on('error', () => resolve(false));
});

async function main() {
  if (await healthy()) throw new Error(`Port ${env.APP_PORT} is already in use`);
  run(path.join(dist, 'infrastructure/database/scripts/deploy.js'));
  const db = new Client({ host: env.DB_HOST, port: Number(env.DB_PORT), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME, options: '-c app.system=on' });
  await db.connect();
  const { rowCount: filled } = await db.query('SELECT 1 FROM tenants LIMIT 1');
  await db.end();
  if (!filled) run(path.join(__dirname, 'measure-seed.cjs'), { DB_USER: env.DB_OWNER_USER, DB_PASSWORD: env.DB_OWNER_PASSWORD });

  fs.mkdirSync(path.dirname(out), { recursive: true });
  const log = fs.openSync(`${out}.api.log`, 'w');
  const api = spawn(process.execPath, [path.join(dist, 'main.js')], { cwd: root, env, stdio: ['ignore', log, log] });
  // The workers follow the main process.
  const stop = () => api.kill();
  process.on('exit', stop);
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1));
  for (let i = 0; !(await healthy()); i += 1) {
    if (i > 60 || api.exitCode !== null) throw new Error(`The API did not start, see ${out}.api.log`);
    await new Promise((done) => setTimeout(done, 1000));
  }
  await new Promise((done) => setTimeout(done, 3000)); // the other workers
  run(path.join(__dirname, 'measure.cjs'), { MEASURE_URL: `http://127.0.0.1:${env.APP_PORT}/api/v1`, MEASURE_TENANT: 'perf',
    MEASURE_SERVER_PID: String(api.pid), MEASURE_OUT: out });
}

main().then(() => process.exit(0), (error) => { console.error(error.message); process.exit(1); });
