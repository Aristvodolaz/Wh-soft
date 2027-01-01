// node --test preflight.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { doubts, parseBadging, readApk, readSources } from './preflight.mjs';

const sources = readSources();
const good = {
  email: 'admin@client.ru',
  sources,
  apk: { ...sources },
  release: sources.release,
  capabilities: { operationalProfile: 'WMS', readOnly: false, modules: ['LOADING'] },
  warehouses: [{ code: 'FT-AB12CD', name: 'Полевая проверка AB12CD' }, { code: 'WMK2F0A1B', name: 'Смена MK2F0A1B' }],
  users: [{ email: 'Admin@client.ru' }, { email: 'rabotnik1-ab12cd@field.test' }, { email: 'worker-x@shift.test' }],
};

test('an isolated organisation with matching versions passes', () => assert.deepEqual(doubts(good), []));

test('the sources name a release and a version', () => {
  assert.match(sources.release, /^[A-Za-z]\w*\d{13}$/);
  assert.equal(sources.applicationId, 'com.wmsplatform');
});

for (const [name, change, reason] of [
  ['a warehouse of somebody else', { warehouses: [...good.warehouses, { code: 'MAIN', name: 'Основной' }] }, /чужие склады: Основной/],
  ['a warehouse that only borrows the code', { warehouses: [{ code: 'FT-AB12CD', name: 'Основной' }] }, /чужие склады/],
  ['a real person', { users: [...good.users, { email: 'ivan@client.ru' }] }, /другие учётные записи: ivan/],
  ['a look-alike address', { users: [{ email: 'ivan@field.test.ru' }] }, /другие учётные записи/],
  ['a MICRO organisation', { capabilities: { ...good.capabilities, operationalProfile: 'MICRO' } }, /MICRO/],
  ['a read-only organisation', { capabilities: { ...good.capabilities, readOnly: true } }, /только для чтения/],
  ['no loading module', { capabilities: { ...good.capabilities, modules: [] } }, /модуль погрузки/],
  ['another application', { apk: { ...good.apk, applicationId: 'com.other' } }, /другое приложение: com.other/],
  ['an old APK', { apk: { ...good.apk, versionCode: '0' } }, /Версия APK/],
  ['another server', { release: 'Old1710000000010' }, /Версия сервера Old/],
  ['a server that does not say its version', { release: undefined }, /Версия сервера неизвестна/],
])
  test(`stops at ${name}`, () => {
    const found = doubts({ ...good, ...change });
    assert.equal(found.length, 1);
    assert.match(found[0], reason);
  });

test('an unreadable or missing APK is a refusal, not a pass', () => {
  assert.throws(() => readApk(undefined), /FIELD_APK/);
  assert.throws(() => readApk(import.meta.filename, {}), /aapt2/);
  assert.equal(doubts({ ...good, apk: parseBadging('garbage') }).length, 2);
});
