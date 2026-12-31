// Runs each e2e spec file in its own Jest process, so heap use in one suite cannot fail another
// (the health check's 512 MB heap threshold tripped in the shared in-band run).
// --forceExit: the suites leave open handles that stop Jest from exiting on its own.
// Requires E2E_DB_NAME, which must end in _test; .env.test points at an unmarked database.
const { readdirSync } = require('fs');
const { spawnSync } = require('child_process');
const path = require('path');

if (!process.env.E2E_DB_NAME) {
  console.error('Set E2E_DB_NAME to the verified test database (ends with _test), e.g. inventum_test.');
  process.exit(2);
}

const root = path.resolve(__dirname, '..');
const jest = path.join(root, 'node_modules', 'jest', 'bin', 'jest.js');
const specs = readdirSync(__dirname).filter((f) => f.endsWith('.e2e-spec.ts')).sort();

const failed = [];
for (const spec of specs) {
  const r = spawnSync(
    process.execPath,
    [jest, '--config', './test/jest-e2e.json', '--runInBand', '--forceExit', `test/${spec}`],
    { cwd: root, stdio: 'inherit', env: process.env },
  );
  console.log(`[e2e-split] ${spec}: exit ${r.status}`);
  if (r.status !== 0) failed.push(spec);
}

console.log(failed.length ? `[e2e-split] failed: ${failed.join(', ')}` : `[e2e-split] all ${specs.length} files passed`);
process.exit(failed.length ? 1 : 0);
