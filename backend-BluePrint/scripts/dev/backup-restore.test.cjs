const test = require('node:test');
const assert = require('node:assert');
const { checkPlan, compare, TARGET } = require('./backup-restore.cjs');

test('only the dedicated restore database may be a target', () => {
  assert.ok(checkPlan({ source: 'a', target: 'inventum_restore_test', force: true, targetIsEmpty: true }).length > 0);
  assert.ok(checkPlan({ source: TARGET, target: TARGET, force: true, targetIsEmpty: true }).length > 0);
  assert.deepEqual(checkPlan({ source: 'a', target: TARGET, force: false, targetIsEmpty: true }), []);
});

test('non-empty target needs --force', () => {
  assert.ok(checkPlan({ source: 'a', target: TARGET, force: false, targetIsEmpty: false }).length > 0);
  assert.deepEqual(checkPlan({ source: 'a', target: TARGET, force: true, targetIsEmpty: false }), []);
});

test('compare flags a differing hash', () => {
  const mk = (h) => ({ columns: [], indexes: [], constraints: [], policies: [], rows: { t: 1 }, hash: { t: h }, perTenant: {}, named: {} });
  assert.ok(compare(mk('x'), mk('x')).every((r) => r[3]));
  assert.ok(compare(mk('x'), mk('y')).some((r) => !r[3]));
});
