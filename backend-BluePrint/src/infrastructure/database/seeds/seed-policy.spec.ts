import { assertDemoSeedAllowed, assertTestDatabase } from './seed-policy';

describe('seed policy', () => {
  it('rejects demo data in production', () => {
    expect(() => assertDemoSeedAllowed({ APP_ENV: 'production' })).toThrow(/production/);
    expect(() => assertDemoSeedAllowed({ NODE_ENV: 'production' })).toThrow(/production/);
    expect(() => assertDemoSeedAllowed({ APP_ENV: 'development', NODE_ENV: 'production' })).toThrow(
      /production/,
    );
  });

  it('allows demo data in development and test', () => {
    expect(() => assertDemoSeedAllowed({ APP_ENV: 'development' })).not.toThrow();
    expect(() => assertDemoSeedAllowed({ APP_ENV: 'test' })).not.toThrow();
  });

  it('rejects the development database name for tests', () => {
    expect(() => assertTestDatabase({ APP_ENV: 'test', DB_NAME: 'wms_db' })).toThrow(/wms_db/);
    expect(() => assertTestDatabase({ APP_ENV: 'production', DB_NAME: 'wms_test' })).toThrow(
      /production/,
    );
    expect(() => assertTestDatabase({ APP_ENV: 'test', DB_NAME: 'wms_test' })).not.toThrow();
  });
});
