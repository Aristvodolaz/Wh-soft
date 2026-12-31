import { readdirSync, readFileSync } from 'fs';
import { join, relative, sep } from 'path';
import {
  bindTenant,
  databaseSettings,
  runAsSystem,
  runAsTenant,
  runRequest,
} from './tenant-context';

const SRC = join(__dirname, '..', '..');

/** Files that may see every organisation. Adding one is a security decision: say why here. */
const SYSTEM_CALLERS = [
  'infrastructure/event-bus/outbox-worker.service.ts', // relays events and cleans the ledger of all organisations
  'modules/auth/application/services/auth.service.ts', // finds the organisation by its slug before sign-in
  'modules/integration/integration-keys.service.ts', // finds the organisation by the hash of its API key
  'modules/optimization/application/services/replenishment-scheduler.ts', // lists the warehouses of all organisations
  'modules/organization/application/license.service.ts', // hourly check of the licences of all organisations
  'shared/interceptors/system-context.interceptor.ts', // platform administration and invitation tokens
];

describe('tenant context', () => {
  it('gives the system context only to the listed files', () => {
    const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
      .map((f) => relative(SRC, join(SRC, f)).split(sep).join('/'));
    const using = (pattern: RegExp) =>
      files.filter((f) => pattern.test(readFileSync(join(SRC, f), 'utf8')));
    const callers = using(/\brunAsSystem\b/).filter(
      (f) => f !== 'shared/database/tenant-context.ts',
    );
    expect(callers.filter((f) => !SYSTEM_CALLERS.includes(f))).toEqual([]);
    expect(using(/app\.system/).sort()).toEqual([
      'infrastructure/database/data-source.ts', // operator tools: migrations, seeds, bootstrap
      'infrastructure/database/migrations/1710000000070-TenantRowLevelSecurity.ts',
      'infrastructure/database/tenant-client.ts',
      'shared/database/tenant-context.ts',
    ]);
  });

  it('starts empty, follows the bound organisation and cannot leave the system context by binding', async () => {
    expect(databaseSettings()).toEqual(['', '']);
    bindTenant('a'); // outside a request there is nothing to bind to
    expect(databaseSettings()).toEqual(['', '']);
    await runRequest(async () => {
      expect(databaseSettings()).toEqual(['', '']);
      bindTenant('a');
      await Promise.resolve();
      expect(databaseSettings()).toEqual(['a', '']);
      expect(runAsTenant('b', databaseSettings)).toEqual(['b', '']);
      runAsSystem(() => {
        bindTenant('b');
        expect(databaseSettings()).toEqual(['', 'on']);
      });
      expect(databaseSettings()).toEqual(['a', '']);
    });
  });
});
