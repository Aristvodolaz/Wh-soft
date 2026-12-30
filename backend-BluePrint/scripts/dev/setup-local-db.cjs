// Idempotent setup: app role, dev/test/demo databases with ownership markers, local env files.
// Connects with the project's own cluster admin role (from .env.test, gitignored). Never prints secrets.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');
const { ENVIRONMENTS, APP_ROLE, PROJECT_PG_PORT, PROJECT_REDIS_PORT, marker, parseEnvFile } = require('./local-env.cjs');

const root = path.resolve(__dirname, '..', '..');
const admin = parseEnvFile(fs.readFileSync(path.join(root, '.env.test'), 'utf8'));
const hex = (n) => crypto.randomBytes(n).toString('hex');

(async () => {
  const c = new Client({ host: '127.0.0.1', port: PROJECT_PG_PORT, user: admin.DB_USER, password: admin.DB_PASSWORD, database: 'postgres' });
  await c.connect();

  // Reuse the existing app password if the role already has a local env file; otherwise create one.
  const existing = Object.keys(ENVIRONMENTS).map((n) => path.join(root, ENVIRONMENTS[n].file)).find((f) => fs.existsSync(f));
  const password = existing ? parseEnvFile(fs.readFileSync(existing, 'utf8')).DB_PASSWORD : hex(24);

  const role = await c.query('select 1 from pg_roles where rolname = $1', [APP_ROLE]);
  if (role.rowCount === 0) {
    await c.query(`create role ${APP_ROLE} login nosuperuser nocreatedb nocreaterole password '${password}'`);
    console.log(`created role ${APP_ROLE}`);
  } else {
    await c.query(`alter role ${APP_ROLE} login nosuperuser nocreatedb nocreaterole password '${password}'`);
    console.log(`role ${APP_ROLE} present; password set`);
  }

  for (const [name, spec] of Object.entries(ENVIRONMENTS)) {
    const db = await c.query('select 1 from pg_database where datname = $1', [spec.db]);
    if (db.rowCount === 0) {
      await c.query(`create database ${spec.db} owner ${APP_ROLE}`);
      console.log(`created database ${spec.db}`);
    }
    await c.query(`comment on database ${spec.db} is '${marker(name)}'`);
    const file = path.join(root, spec.file);
    if (!fs.existsSync(file)) {
      const port = { development: 3030, test: 3031, demo: 3032 }[name];
      fs.writeFileSync(file, [
        `APP_ENV=${spec.appEnv}`, `APP_PORT=${port}`, 'APP_CORS_ORIGIN=http://localhost:3000',
        'DB_HOST=127.0.0.1', `DB_PORT=${PROJECT_PG_PORT}`, `DB_USER=${APP_ROLE}`, `DB_PASSWORD=${password}`,
        `DB_NAME=${spec.db}`, 'DB_SSL=false',
        'REDIS_HOST=127.0.0.1', `REDIS_PORT=${PROJECT_REDIS_PORT}`, `REDIS_PASSWORD=${admin.REDIS_PASSWORD}`,
        `JWT_SECRET=${hex(32)}`, 'JWT_EXPIRES_IN=15m', `JWT_REFRESH_SECRET=${hex(32)}`, 'JWT_REFRESH_EXPIRES_IN=7d',
        'THROTTLE_TTL=60', 'THROTTLE_LIMIT=1000', 'MOBILE_PIN_EXPIRES_IN=12h', '',
      ].join('\n'));
      console.log(`wrote ${spec.file} (secrets not shown)`);
    }
  }
  await c.end();
  console.log('setup complete');
})().catch((e) => { console.error('SETUP_FAILED', e.code || e.message); process.exit(1); });
