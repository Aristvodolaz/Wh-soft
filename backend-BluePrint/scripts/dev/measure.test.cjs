// node --test scripts/dev/measure.test.cjs
const test = require('node:test');
const assert = require('node:assert');
process.env.MEASURE_TENANT ??= 't';
process.env.MEASURE_PASSWORD ??= 'p';
const { Budget, summary } = require('./measure.cjs');

test('the load is spread evenly and stops at the limit of each user and route', () => {
  const budget = new Budget();
  budget.limit = 3;
  const taken = Array.from({ length: 7 }, () => budget.take(['a', 'b'], 'orders'));
  assert.deepStrictEqual(taken, ['a', 'b', 'a', 'b', 'a', 'b', null]);
  assert.strictEqual(budget.take(['a', 'b'], 'tasks'), 'a'); // another route has its own counter
});

test('refused and failed requests are errors, slow ones are counted against the target', () => {
  const results = [...Array(96).fill({ status: 200, ms: 100 }), { status: 200, ms: 301 }, { status: 429, ms: 2 }, { status: 500, ms: 9 }, { status: 0, ms: 9 }];
  assert.deepStrictEqual(summary(results, 10), { requests: 100, rps: 10, p50: 100, p95: 100, p99: 301, max: 301, overTargetPct: 1, errors: 3, limited: 1 });
});
