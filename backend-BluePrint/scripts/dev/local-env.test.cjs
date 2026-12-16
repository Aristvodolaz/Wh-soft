const test = require('node:test');
const assert = require('node:assert/strict');
const { checkLocalEnv } = require('./local-env.cjs');

const good = {
  APP_ENV: 'development', DB_HOST: '127.0.0.1', DB_PORT: '15432', DB_USER: 'inventum_app',
  DB_NAME: 'inventum_dev', REDIS_HOST: '127.0.0.1', REDIS_PORT: '6399',
};

test('accepts the project-owned development configuration', () => {
  assert.deepEqual(checkLocalEnv(good, 'development'), []);
});

test('refuses a remote database host', () => {
  const p = checkLocalEnv({ ...good, DB_HOST: '155.212.216.148' }, 'development');
  assert.ok(p.some((x) => x.includes('not loopback')));
});

test('refuses the unrelated PostgreSQL on 5432 and a foreign database name', () => {
  const p = checkLocalEnv({ ...good, DB_PORT: '5432', DB_NAME: 'wms_db' }, 'development');
  assert.ok(p.some((x) => x.includes('DB_PORT')));
  assert.ok(p.some((x) => x.includes('DB_NAME')));
});

test('refuses production and cross-environment use', () => {
  assert.ok(checkLocalEnv({ ...good, APP_ENV: 'production' }, 'development').length > 0);
  assert.ok(checkLocalEnv({ ...good, DB_NAME: 'inventum_dev' }, 'demo').some((x) => x.includes('DB_NAME')));
});

test('refuses a non-loopback Redis and a superuser-style role', () => {
  assert.ok(checkLocalEnv({ ...good, REDIS_HOST: '155.212.216.148' }, 'development').length > 0);
  assert.ok(checkLocalEnv({ ...good, DB_USER: 'postgres' }, 'development').length > 0);
});
