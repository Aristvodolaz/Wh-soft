// Shared local-environment definitions and the safety guard.
// Loopback alone is not proof of ownership: each environment has a fixed database name,
// role, port and a database comment marker that must match before any write happens.
const fs = require('fs');
const path = require('path');

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
const PROJECT_PG_PORT = 15432;
const PROJECT_REDIS_PORT = 6399;
const APP_ROLE = 'inventum_app';

const ENVIRONMENTS = {
  // appEnv must be a value the backend accepts (development | test | production).
  development: { db: 'inventum_dev', appEnv: 'development', file: '.env.development.local' },
  // extraDbs: approved additional names for the same environment (owner-approved 2026-12-18 for the
  // fresh-migration verification). The database must still carry the environment marker to be used.
  test: { db: 'inventum_test', extraDbs: ['inventum_r05_test', 'inventum_r05_upgrade_test', 'inventum_restore_test', 'inventum_restore_drill_test', 'inventum_join_test'], appEnv: 'test', file: '.env.test.local' },
  demo: { db: 'inventum_demo', appEnv: 'development', file: '.env.demo.local' },
};

const marker = (name) => `inventum-local:${name}`;

function parseEnvFile(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

// Returns the list of violations; an empty list means the configuration may be used.
function checkLocalEnv(env, name) {
  const spec = ENVIRONMENTS[name];
  const problems = [];
  if (!spec) return [`unknown environment "${name}"`];
  if (env.APP_ENV !== spec.appEnv) problems.push(`APP_ENV must be "${spec.appEnv}"`);
  if (env.NODE_ENV === 'production' || env.APP_ENV === 'production') problems.push('production environment is refused');
  if (!LOOPBACK.has(env.DB_HOST)) problems.push(`DB_HOST "${env.DB_HOST}" is not loopback`);
  if (Number(env.DB_PORT) !== PROJECT_PG_PORT) problems.push(`DB_PORT must be ${PROJECT_PG_PORT}`);
  if (env.DB_USER !== APP_ROLE) problems.push(`DB_USER must be ${APP_ROLE}`);
  const allowedDbs = [spec.db, ...(spec.extraDbs || [])];
  if (!allowedDbs.includes(env.DB_NAME)) problems.push(`DB_NAME must be one of ${allowedDbs.join(', ')}`);
  if (!LOOPBACK.has(env.REDIS_HOST)) problems.push(`REDIS_HOST "${env.REDIS_HOST}" is not loopback`);
  if (Number(env.REDIS_PORT) !== PROJECT_REDIS_PORT) problems.push(`REDIS_PORT must be ${PROJECT_REDIS_PORT}`);
  return problems;
}

// Loads .env.<name>.local and lets already-set process variables win, as the backend does.
function loadLocalEnv(root, name) {
  const spec = ENVIRONMENTS[name];
  if (!spec) throw new Error(`unknown environment "${name}"`);
  const file = path.join(root, spec.file);
  if (!fs.existsSync(file)) throw new Error(`${spec.file} is missing; run dev:setup first`);
  const fileEnv = parseEnvFile(fs.readFileSync(file, 'utf8'));
  return { ...fileEnv, ...process.env, APP_ENV: spec.appEnv };
}

module.exports = { ENVIRONMENTS, APP_ROLE, PROJECT_PG_PORT, PROJECT_REDIS_PORT, marker, parseEnvFile, checkLocalEnv, loadLocalEnv };
