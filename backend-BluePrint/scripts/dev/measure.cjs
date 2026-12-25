// Measures the targets of table 1 of the business plan against a running LOCAL server.
//   node scripts/dev/measure.cjs
// Needs a test database with users perf-1..perf-50@… (1-20 MANAGER, the rest WORKER) that share MEASURE_PASSWORD.
// The sync step completes the open INSPECT tasks of perf-50, so run it on a throwaway database only.
// Start the server with a high THROTTLE_LIMIT: all sessions here share one address.
const { randomUUID } = require('crypto');
const http = require('http');
const os = require('os');
const path = require('path');

const BASE = new URL(process.env.MEASURE_URL ?? 'http://127.0.0.1:3030/api/v1');
const { MEASURE_TENANT: tenantSlug, MEASURE_PASSWORD: password, MEASURE_WAREHOUSE: warehouse } = process.env;
const EMAIL_DOMAIN = process.env.MEASURE_EMAIL_DOMAIN ?? 'blueprint.com';
const PARALLEL = 100;
const SESSIONS = 50;
const SECONDS = Number(process.env.MEASURE_SECONDS ?? 15);

if (!['127.0.0.1', 'localhost'].includes(BASE.hostname)) throw new Error('Only a local server may be measured');
if (!tenantSlug || !password || !warehouse) throw new Error('Set MEASURE_TENANT, MEASURE_PASSWORD, MEASURE_WAREHOUSE');

const agent = new http.Agent({ keepAlive: true, maxSockets: 500 });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

function call(method, url, token, body, headers) {
  const started = performance.now();
  return new Promise((resolve) => {
    const finish = (status, text) => resolve({ status, ms: performance.now() - started, text });
    const req = http.request(
      { agent, method, hostname: BASE.hostname, port: BASE.port, path: BASE.pathname + url,
        headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers } },
      (res) => {
        const parts = [];
        res.on('data', (part) => parts.push(part));
        res.on('end', () => finish(res.statusCode, Buffer.concat(parts).toString()));
      },
    );
    req.on('error', (error) => finish(0, error.message));
    req.end(body && JSON.stringify(body));
  });
}
const data = (answer) => { const parsed = JSON.parse(answer.text); return parsed.data ?? parsed; };

function summary(results) {
  const ms = results.map((r) => r.ms).sort((a, b) => a - b);
  const at = (q) => Math.round(ms[Math.min(ms.length - 1, Math.floor(ms.length * q))]);
  return { requests: ms.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1),
    over300Pct: Math.round((ms.filter((v) => v > 300).length / ms.length) * 1000) / 10,
    errors: results.filter((r) => r.status < 200 || r.status > 299).length };
}

/** Share of busy CPU time of the whole machine while `work` runs: a busy machine spoils the numbers. */
async function cpuDuring(work) {
  const times = () => os.cpus().reduce((sum, { times: t }) => {
    const all = t.user + t.nice + t.sys + t.idle + t.irq;
    return [sum[0] + all - t.idle, sum[1] + all];
  }, [0, 0]);
  const before = times();
  const result = await work();
  const after = times();
  return [Math.round(((after[0] - before[0]) / (after[1] - before[1])) * 100), result];
}

async function main() {
  const [background] = await cpuDuring(() => wait(2000));
  console.log(`Процессор до начала замера занят на ${background}% (${os.cpus().length} потоков)`);
  const tokens = [];
  for (let n = 1; n <= SESSIONS; n += 1) {
    const answer = await call('POST', '/auth/login', null, { tenantSlug, email: `perf-${n}@${EMAIL_DOMAIN}`, password },
      { 'X-Forwarded-For': `10.0.0.${n}` }); // sign-ins are limited per address
    if (answer.status !== 200) throw new Error(`login perf-${n}: ${answer.status} ${answer.text}`);
    tokens.push(data(answer).accessToken);
  }
  const managers = tokens.slice(0, 20);
  const workers = tokens.slice(20, 49);
  const q = `warehouseId=${warehouse}`;
  const routes = {
    'список заказов': [managers, `/orders?${q}&limit=20`],
    'поиск заказа': [managers, `/orders?${q}&limit=20&search=PERF-5000`],
    'список задач': [managers, `/tasks?${q}&limit=20`],
    'мои задачи': [workers, '/tasks/my?limit=20'],
    'товары': [managers, '/inventory/products?limit=20'],
    'остатки склада': [managers, `/inventory?${q}&limit=20`],
    'журнал операций': [managers, `/inventory/movements?${q}&limit=20`],
    'дашборд': [managers, `/analytics/dashboard?${q}`],
    'показатели': [managers, `/analytics/performance?${q}`],
    'склады': [managers, '/warehouses'],
  };
  const pick = (list, n) => list[n % list.length];
  /** `PARALLEL` requests are always in flight: the next one starts when one ends. */
  const pressure = async (names, seconds) => {
    const results = [];
    const until = performance.now() + seconds * 1000;
    let n = 0;
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      while (performance.now() < until) {
        const name = names[n % names.length];
        n += 1;
        const [who, url] = routes[name];
        results.push({ name, ...(await call('GET', url, pick(who, n))) });
      }
    }));
    return results;
  };

  const names = Object.keys(routes);
  await pressure(names, 3); // warm-up: JIT, pool, caches
  const alone = {};
  for (const name of names) {
    const [who, url] = routes[name];
    const runs = [];
    for (let i = 0; i < 10; i += 1) runs.push(await call('GET', url, pick(who, i)));
    alone[name] = summary(runs).p50;
  }

  const [busy, mixed] = await cpuDuring(() => pressure(names, SECONDS));
  console.log(`\n1. REST, ${PARALLEL} запросов постоянно в работе, ${SECONDS} с, ${Math.round(mixed.length / SECONDS)} запросов/с, процессор занят на ${busy}%`);
  console.table({ 'ВСЕ': { ...summary(mixed) }, ...Object.fromEntries(names.map((name) => [name, { ...summary(mixed.filter((r) => r.name === name)), alone: alone[name] }])) });

  if (process.env.MEASURE_ONLY === 'rest') return;
  const bursts = [];
  for (let i = 0; i < 10; i += 1) {
    bursts.push(...(await Promise.all(Array.from({ length: PARALLEL }, (_, n) => {
      const [who, url] = routes[names[n % names.length]];
      return call('GET', url, pick(who, n + i));
    }))));
    await wait(300);
  }
  console.log(`2. REST, 10 залпов по ${PARALLEL} одновременных запросов`);
  console.table({ 'ВСЕ': summary(bursts) });

  // The browser client library is a dependency of the web app, so nothing new is installed here.
  const { io } = require(path.resolve(__dirname, '../../../web-BluePrint/node_modules/socket.io-client'));
  const lost = [];
  const sockets = await Promise.all(tokens.map((token) => new Promise((resolve, reject) => {
    const socket = io(`${BASE.origin}/ws`, { auth: { token }, transports: ['websocket'], reconnection: false });
    socket.on('connected', () => resolve(socket));
    socket.on('connect_error', reject);
    socket.on('disconnect', (reason) => lost.push(reason));
  })));
  const live = [];
  const until = Date.now() + SECONDS * 1000;
  await Promise.all(tokens.map(async (token, n) => {
    await wait(n * 20);
    for (let i = 0; Date.now() < until; i += 1) {
      const options = names.filter((name) => (n < 20) === (routes[name][0] === managers));
      live.push(await call('GET', routes[options[i % options.length]][1], token));
      await wait(1000);
    }
  }));
  console.log(`3. ${SESSIONS} сессий с открытым каналом событий, запрос в секунду от каждой; обрывов: ${lost.length}`);
  console.table({ 'ВСЕ': summary(live) });
  sockets.forEach((socket) => socket.disconnect());

  // Reconnect of a terminal: the whole outbox in batches of 50 (SyncEngine.MAX_BATCH), in order, then the task pull.
  const worker = tokens[49];
  const tasks = [];
  const pullStarted = performance.now();
  for (let query = 'limit=200'; query; ) {
    const answer = await call('GET', `/sync/pull?${query}`, worker);
    if (answer.status !== 200) throw new Error(`pull: ${answer.status} ${answer.text.slice(0, 300)}`);
    const page = data(answer);
    tasks.push(...page.tasks);
    const [afterUpdatedAt, afterId] = page.nextCursor?.split('|') ?? [];
    query = afterId && `${new URLSearchParams({ limit: 200, snapshot: true, until: page.cursor, afterUpdatedAt, afterId })}`;
  }
  const pullMs = performance.now() - pullStarted;
  const open = tasks.filter((task) => task.type === 'INSPECT' && task.status === 'ASSIGNED');
  const operations = open.flatMap((task) => ['TASK_START', 'TASK_COMPLETE'].map((type) => (
    { opId: randomUUID(), type, payload: { taskId: task.id }, occurredAt: new Date().toISOString() })));
  const outcomes = {};
  const pushStarted = performance.now();
  for (let i = 0; i < operations.length; i += 50) {
    const answer = await call('POST', '/sync/push', worker, { deviceId: 'measure', operations: operations.slice(i, i + 50) });
    if (answer.status > 299 || !answer.status) throw new Error(`push: ${answer.status} ${answer.text.slice(0, 300)}`);
    for (const result of data(answer).results) outcomes[result.outcome] = (outcomes[result.outcome] ?? 0) + 1;
  }
  console.log(`4. Синхронизация: операций ${operations.length}, отправка ${Math.round(performance.now() - pushStarted)} мс, загрузка заданий (${tasks.length}) ${Math.round(pullMs)} мс`, outcomes);
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
