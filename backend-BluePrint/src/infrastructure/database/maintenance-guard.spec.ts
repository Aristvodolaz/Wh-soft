import { databaseIdentityProblems, validateApplyRequest, SavedPlan } from './maintenance-guard';

const TENANT = '11111111-2222-4333-8444-555555555555';
const OTHER = '66666666-7777-4888-8999-aaaaaaaaaaaa';
const NOW = new Date('2026-12-16T12:00:00Z');

// The project's own test environment (scripts/dev/local-env.cjs), with synthetic values only.
const LOCAL = {
  APP_ENV: 'test',
  DB_HOST: '127.0.0.1',
  DB_PORT: '15432',
  DB_USER: 'inventum_app',
  DB_NAME: 'inventum_test',
  REDIS_HOST: '127.0.0.1',
  REDIS_PORT: '6399',
};
const plan = (over: Partial<SavedPlan> = {}): SavedPlan => ({
  mode: 'DRY_RUN',
  tenantId: TENANT,
  generatedAt: new Date(NOW.getTime() - 3600_000).toISOString(),
  target: { host: '127.0.0.1', port: 15432, database: 'inventum_test' },
  items: [],
  ...over,
});
const request = (
  env: Record<string, string>,
  over: Partial<Parameters<typeof validateApplyRequest>[0]> = {},
) => ({
  envName: 'test',
  env,
  tenant: TENANT,
  confirm: TENANT,
  plan: plan(),
  now: NOW,
  ...over,
});

describe('apply guard (pure, no connection)', () => {
  it('allows the authorized project-owned local test database with a valid approved plan', () => {
    expect(validateApplyRequest(request(LOCAL))).toEqual([]);
  });

  it('refuses an unknown local database name', () => {
    expect(
      validateApplyRequest(request({ ...LOCAL, DB_NAME: 'inventum_other' })).join(' '),
    ).toMatch(/DB_NAME/);
  });

  it('refuses an incorrect local port (the unrelated 5432 instance)', () => {
    expect(validateApplyRequest(request({ ...LOCAL, DB_PORT: '5432' })).join(' ')).toMatch(
      /DB_PORT/,
    );
  });

  it('refuses a foreign database name', () => {
    expect(validateApplyRequest(request({ ...LOCAL, DB_NAME: 'wms_db' })).join(' ')).toMatch(
      /DB_NAME/,
    );
  });

  it('refuses a remote host (documentation-range address), with or without ALLOW_REMOTE_DATABASE', () => {
    const remote = { ...LOCAL, DB_HOST: '192.0.2.10' };
    expect(validateApplyRequest(request(remote)).join(' ')).toMatch(/not loopback/);
    expect(
      validateApplyRequest(request({ ...remote, ALLOW_REMOTE_DATABASE: 'true' })).join(' '),
    ).toMatch(/not loopback/);
  });

  it('refuses a production environment class', () => {
    expect(
      validateApplyRequest(request({ ...LOCAL, APP_ENV: 'production' })).length,
    ).toBeGreaterThan(0);
  });

  it('refuses a missing explicit confirmation', () => {
    expect(validateApplyRequest(request(LOCAL, { confirm: undefined })).join(' ')).toMatch(
      /confirmation is missing/,
    );
  });

  it('refuses a confirmation that names another tenant', () => {
    expect(validateApplyRequest(request(LOCAL, { confirm: OTHER })).join(' ')).toMatch(
      /does not match/,
    );
  });

  it('refuses a missing plan', () => {
    expect(validateApplyRequest(request(LOCAL, { plan: undefined })).join(' ')).toMatch(
      /saved dry-run plan is required/,
    );
  });

  it('refuses a stale plan', () => {
    const stale = plan({ generatedAt: new Date(NOW.getTime() - 48 * 3600_000).toISOString() });
    expect(validateApplyRequest(request(LOCAL, { plan: stale })).join(' ')).toMatch(/stale/);
  });

  it('refuses a plan for another tenant, or for another database', () => {
    expect(
      validateApplyRequest(request(LOCAL, { plan: plan({ tenantId: OTHER }) })).join(' '),
    ).toMatch(/another tenant/);
    expect(
      validateApplyRequest(
        request(LOCAL, {
          plan: plan({ target: { host: '127.0.0.1', port: 15432, database: 'inventum_x_test' } }),
        }),
      ).join(' '),
    ).toMatch(/different database/);
  });

  it('refuses a live database without the project ownership marker', () => {
    const live = { database: 'inventum_test', port: 15432, comment: null };
    expect(databaseIdentityProblems('test', LOCAL, live).join(' ')).toMatch(/ownership marker/);
    expect(
      databaseIdentityProblems('test', LOCAL, { ...live, comment: 'inventum-local:test' }),
    ).toEqual([]);
  });
});
