import { databaseSsl, assertBackupDatabase, assertImageTag } from './release-policy';

describe('release policy', () => {
  it('checks the database certificate unless the operator turns that check off', () => {
    expect(databaseSsl({})).toBe(false);
    expect(databaseSsl({ DB_SSL: 'true' })).toEqual({ rejectUnauthorized: true });
    expect(databaseSsl({ DB_SSL: 'true', DB_SSL_REJECT_UNAUTHORIZED: 'false' })).toEqual({
      rejectUnauthorized: false,
    });
  });

  it('refuses the developer database and a latest image tag', () => {
    expect(() => assertBackupDatabase('wms_db')).toThrow(/wms_db/);
    expect(() => assertBackupDatabase('')).toThrow(/wms_db/);
    expect(assertBackupDatabase('wms_test')).toBe('wms_test');
    expect(() => assertImageTag('wms-platform/api:latest')).toThrow(/latest/);
    expect(() => assertImageTag('wms-platform/api:abc123')).not.toThrow();
  });
});
