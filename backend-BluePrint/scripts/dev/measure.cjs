// Measures the targets of table 1 of the business plan against a running LOCAL server and writes JSON + Markdown.
//   node scripts/dev/measure.cjs            (measure-stand.cjs prepares the database, starts the server and calls this)
// Needs a test database with users perf-1..perf-50@… (1-20 MANAGER, the rest WORKER) that share MEASURE_PASSWORD.
// The sync step completes the open INSPECT tasks of perf-50, so run it on a throwaway database only.
//
// The rate limiter stays at its working value. It counts signed-in requests per user and route, so the load is
// spread over 50 real sessions and never spends more than the limit the server itself reports (X-RateLimit-Limit).
//
// MEASURE_TENANT, MEASURE_PASSWORD   required
// MEASURE_URL        default http://127.0.0.1:3030/api/v1
// MEASURE_SECONDS    length of one run, default 12: a run must fit the limit of one window;  MEASURE_RUNS  number of runs, default 5
// MEASURE_ONLY=rest  only the 100-parallel runs
// MEASURE_WRITES=1   mixed load: every fourth or so request creates an order or a product or corrects stock;
//                    an external system sends 500 products at a time next to it; the rights of all 50 users change
//                    ten times while their event channels are open (needs DB_*)
// MEASURE_OUT        output path without extension, default logs/measure-<time>
// MEASURE_SERVER_PID main process of the API: CPU and RAM of the API;  DB_*, REDIS_*  stand description, connections
const { execFileSync } = require('child_process');
const { createHash, randomBytes, randomUUID } = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');

const { env } = process;
const BASE = new URL(env.MEASURE_URL ?? 'http://127.0.0.1:3030/api/v1');
const { MEASURE_TENANT: tenantSlug, MEASURE_PASSWORD: password } = env;
const EMAIL_DOMAIN = env.MEASURE_EMAIL_DOMAIN ?? 'blueprint.com';
const PARALLEL = 100;
const SESSIONS = 50;
const TARGET_MS = 300;
const SECONDS = Number(env.MEASURE_SECONDS ?? 12);
const RUNS = Number(env.MEASURE_RUNS ?? 5);
const OUT = path.resolve(env.MEASURE_OUT ?? `logs/measure-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}`);
const WINDOW_MS = Number(env.THROTTLE_TTL ?? 60) * 1000 + 1000;

if (!['127.0.0.1', 'localhost'].includes(BASE.hostname)) throw new Error('Only a local server may be measured');
if (!tenantSlug || !password) throw new Error('Set MEASURE_TENANT, MEASURE_PASSWORD');

const agent = new http.Agent({ keepAlive: true, maxSockets: 500 });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

function call(method, url, token, body, headers) {
  const started = performance.now();
  return new Promise((resolve) => {
    const finish = (status, text, reply = {}) => resolve({ status, ms: performance.now() - started, text, reply });
    const req = http.request(
      { agent, method, hostname: BASE.hostname, port: BASE.port, path: BASE.pathname + url,
        headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }), ...headers } },
      (res) => {
        const parts = [];
        res.on('data', (part) => parts.push(part));
        res.on('end', () => finish(res.statusCode, Buffer.concat(parts).toString(), res.headers));
      },
    );
    req.on('error', (error) => finish(0, error.message));
    req.end(body && JSON.stringify(body));
  });
}
const data = (answer) => { const parsed = JSON.parse(answer.text); return parsed.data ?? parsed; };

function summary(results, seconds) {
  const ms = results.map((r) => r.ms).sort((a, b) => a - b);
  const at = (q) => Math.round(ms[Math.min(ms.length - 1, Math.floor(ms.length * q))]);
  return { requests: ms.length, ...(seconds && { rps: Math.round(ms.length / seconds) }),
    p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1),
    overTargetPct: Math.round((ms.filter((v) => v > TARGET_MS).length / ms.length) * 1000) / 10,
    errors: results.filter((r) => r.status < 200 || r.status > 299).length,
    limited: results.filter((r) => r.status === 429).length };
}
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)];

/** Requests of one user to one route in the current window of the limiter: never more than the server allows. */
class Budget {
  limit = 100; // replaced by the value the server reports
  used = new Map();
  /** The least used of `users` for this route, or null when all of them have spent the window. */
  take(users, route) {
    let best = null;
    for (const user of users) {
      const key = `${user}|${route}`;
      let slot = this.used.get(key);
      if (!slot || performance.now() - slot.since > WINDOW_MS) this.used.set(key, (slot = { since: performance.now(), count: 0 }));
      if (slot.count < this.limit && (!best || slot.count < best.slot.count)) best = { user, slot };
    }
    if (!best) return null;
    best.slot.count += 1;
    return best.user;
  }
}

/** The API process and its workers: [{ pid, cpu (s), rss (MB) }]. Empty when MEASURE_SERVER_PID is not set. */
function apiProcesses() {
  const main = Number(env.MEASURE_SERVER_PID);
  if (!main) return [];
  const out = process.platform === 'win32'
    ? execFileSync('powershell', ['-NoProfile', '-Command',
      `$ids = @(${main}) + @(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${main}' | Where-Object Name -eq 'node.exe' | ForEach-Object ProcessId); ` +
      `Get-Process -Id $ids | ForEach-Object { '{0} {1} {2}' -f $_.Id, [int]($_.TotalProcessorTime.TotalMilliseconds), [int]($_.WorkingSet64 / 1MB) }`]).toString()
    : execFileSync('sh', ['-c', `for p in ${main} $(pgrep -P ${main}); do echo $p $(awk -v h=$(getconf CLK_TCK) '{print int(($14+$15)*1000/h)}' /proc/$p/stat) $(awk '/VmRSS/{print int($2/1024)}' /proc/$p/status); done`]).toString();
  return out.trim().split(/\r?\n/).map((line) => { const [pid, cpu, rss] = line.trim().split(/\s+/).map(Number); return { pid, cpu: cpu / 1000, rss }; });
}

/** Machine CPU, API CPU and RAM, and PostgreSQL connections while `work` runs. */
async function observe(db, work) {
  const times = () => os.cpus().reduce((sum, { times: t }) => {
    const all = t.user + t.nice + t.sys + t.idle + t.irq;
    return [sum[0] + all - t.idle, sum[1] + all];
  }, [0, 0]);
  const connections = [];
  const sample = () => db?.query(
    `SELECT count(*)::int AS open, (count(*) FILTER (WHERE state = 'active'))::int AS active FROM pg_stat_activity
      WHERE datname = current_database() AND pid <> pg_backend_pid()`).then(({ rows }) => connections.push(rows[0]), () => undefined);
  const processesBefore = apiProcesses();
  const timer = setInterval(sample, 500);
  const [before, started] = [times(), performance.now()];
  const result = await work();
  const [after, ended] = [times(), performance.now()];
  clearInterval(timer);
  const processes = apiProcesses();
  const cpu = processes.map(({ pid, cpu: total }) => total - (processesBefore.find((p) => p.pid === pid)?.cpu ?? 0));
  return { result, load: {
    machineCpuPct: Math.round(((after[0] - before[0]) / (after[1] - before[1])) * 100),
    apiCores: processes.length ? Math.round((cpu.reduce((a, b) => a + b, 0) / ((ended - started) / 1000)) * 100) / 100 : null,
    apiRssMb: processes.length ? processes.reduce((sum, p) => sum + p.rss, 0) : null,
    pgConnections: connections.length ? Math.max(...connections.map((c) => c.open)) : null,
    pgActive: connections.length ? Math.max(...connections.map((c) => c.active)) : null,
  } };
}

async function openDb() {
  if (!env.DB_HOST || !env.DB_USER) return null;
  const { Client } = require('pg');
  const db = new Client({ host: env.DB_HOST, port: Number(env.DB_PORT ?? 5432), user: env.DB_USER, password: env.DB_PASSWORD,
    database: env.DB_NAME, options: '-c app.system=on' });
  await db.connect();
  return db;
}

async function describeStand(db, limit) {
  const stand = {
    at: new Date().toISOString(), os: `${os.version()} ${os.release()}`, cpu: `${os.cpus()[0].model.trim()}, ${os.cpus().length} потоков`,
    ramGb: Math.round(os.totalmem() / 2 ** 30), ramFreeGb: Math.round(os.freemem() / 2 ** 30), node: process.version,
    apiProcesses: Number(env.APP_WORKERS ?? 1), poolPerProcess: Number(env.DB_POOL_MAX ?? 20), throttlePerUserAndRoute: `${limit} за ${env.THROTTLE_TTL ?? 60} с`,
  };
  try { stand.commit = execFileSync('git', ['describe', '--always', '--dirty'], { cwd: __dirname }).toString().trim(); } catch { /* no git here */ }
  if (db) {
    const one = async (sql) => (await db.query(sql)).rows[0];
    stand.postgres = (await one('SHOW server_version')).server_version;
    stand.postgresSettings = (await one(`SELECT string_agg(name || '=' || current_setting(name), ', ' ORDER BY name) AS s FROM pg_settings
      WHERE name IN ('max_connections','shared_buffers','work_mem','jit','synchronous_commit','random_page_cost')`)).s;
    const role = await one(`SELECT current_user AS name, rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`);
    stand.databaseRole = `${role.name}: ${role.bypass ? 'ОБХОДИТ RLS, замер недействителен' : 'обычная, RLS действует'}`;
    stand.dataset = (await one(`SELECT format('товаров %s, заказов %s, заданий %s, движений %s, пользователей %s',
      (SELECT count(*) FROM products), (SELECT count(*) FROM orders), (SELECT count(*) FROM tasks),
      (SELECT count(*) FROM inventory_movements), (SELECT count(*) FROM users)) AS s`)).s;
  }
  if (env.REDIS_HOST) {
    const Redis = require('ioredis');
    const redis = new Redis({ host: env.REDIS_HOST, port: Number(env.REDIS_PORT ?? 6379), password: env.REDIS_PASSWORD || undefined });
    stand.redis = /redis_version:(\S+)/.exec(await redis.info('server'))?.[1];
    redis.disconnect();
  }
  return stand;
}

const COLUMNS = [['requests', 'Запросов'], ['rps', 'RPS'], ['p50', 'p50'], ['p95', 'p95'], ['p99', 'p99'], ['max', 'max'],
  ['overTargetPct', `> ${TARGET_MS} мс, %`], ['errors', 'Ошибок'], ['limited', 'из них 429']];
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|---|${'---:|'.repeat(head.length - 1)}`, ...rows.map((r) => `| ${r.map((v) => v ?? '—').join(' | ')} |`)].join('\n');

function markdown(r) {
  const out = [`# Замер ${r.stand.at}`, `## Стенд\n\n${Object.entries(r.stand).map(([k, v]) => `- ${k}: ${v}`).join('\n')}\n- процессор до начала занят на ${r.backgroundCpuPct}%`,
    `## REST: ${PARALLEL} запросов постоянно в работе, прогонов ${r.rest.length} до ${SECONDS} с\n\nВремя в мс. Прогон кончается раньше, если сервер ответил на все запросы, которые ограничитель разрешает за окно.\n\n${table(
      ['Прогон', ...COLUMNS.map((c) => c[1]), 'CPU машины, %', 'Ядер у API', 'CPU API на запрос, мс', 'RAM API, МБ', 'Подключений PG', 'из них активных', 'Длился, с', 'Лимит выбран'],
      r.rest.map((run, i) => [i + 1, ...COLUMNS.map(([k]) => run.all[k]), run.load.machineCpuPct, run.load.apiCores, run.load.apiCpuMsPerRequest, run.load.apiRssMb, run.load.pgConnections, run.load.pgActive, run.seconds, run.limitSpent ? 'да' : 'нет']))}`,
    `**p95, медиана прогонов: ${r.verdict.p95Median} мс, худший прогон: ${r.verdict.p95Worst} мс. Цель ≤ ${TARGET_MS} мс: ${r.verdict.ok ? 'достигнута во всех прогонах' : 'НЕ достигнута во всех прогонах'}.**`,
    `### По каждому запросу, все прогоны вместе\n\n${table(['Запрос', ...COLUMNS.map((c) => c[1]), 'без нагрузки, p50'],
      Object.entries(r.routes).map(([name, s]) => [name, ...COLUMNS.map(([k]) => s[k]), s.alone]))}`];
  if (r.bursts) out.push(`## Залпы по ${PARALLEL} одновременных запросов\n\n${table(COLUMNS.map((c) => c[1]), [COLUMNS.map(([k]) => r.bursts[k])])}`);
  if (r.exchange) out.push(`## Обмен товаров под нагрузкой, по 500 за запрос\n\n${table(COLUMNS.map((c) => c[1]), [COLUMNS.map(([k]) => r.exchange[k])])}`);
  if (r.sessions) out.push(`## ${SESSIONS} сессий с каналом событий, запрос в секунду от каждой\n\n${table([...COLUMNS.map((c) => c[1]), 'Обрывов'], [[...COLUMNS.map(([k]) => r.sessions[k]), r.sessions.lost]])}`);
  if (r.sync) out.push(`## Синхронизация терминала\n\nОпераций ${r.sync.operations}, отправка ${r.sync.pushMs} мс, загрузка заданий (${r.sync.tasks}) ${r.sync.pullMs} мс, итоги: ${JSON.stringify(r.sync.outcomes)}`);
  return `${out.join('\n\n')}\n`;
}

async function main() {
  const db = await openDb();
  const { load: idle } = await observe(null, () => wait(2000));
  console.log(`Процессор до начала замера занят на ${idle.machineCpuPct}% (${os.cpus().length} потоков)`);
  const tokens = [];
  for (let n = 1; n <= SESSIONS; n += 1) {
    // Sign-ins are limited to 10 a minute per address: each session signs in from its own, as through the proxy.
    const answer = await call('POST', '/auth/login', null, { tenantSlug, email: `perf-${n}@${EMAIL_DOMAIN}`, password },
      { 'X-Forwarded-For': `10.0.0.${n}` });
    if (answer.status !== 200) throw new Error(`login perf-${n}: ${answer.status} ${answer.text}`);
    tokens.push(data(answer).accessToken);
  }
  const managers = tokens.slice(0, 20);
  const workers = tokens.slice(20, 49);
  const warehouses = await call('GET', '/warehouses', tokens[0]);
  const warehouse = env.MEASURE_WAREHOUSE ?? (data(warehouses).items ?? data(warehouses))[0].id;
  const budget = new Budget();
  budget.limit = Number(warehouses.reply['x-ratelimit-limit'] ?? budget.limit) - 1; // one spare: the call above
  const q = `warehouseId=${warehouse}`;
  const routes = {
    'список заказов': [managers, `/orders?${q}&limit=20`],
    'поиск заказа': [managers, `/orders?${q}&limit=20&search=PERF-5000`, 'список заказов'], // the same handler: one counter
    'список задач': [managers, `/tasks?${q}&limit=20`],
    'мои задачи': [workers, '/tasks/my?limit=20'],
    'товары': [managers, '/inventory/products?limit=20'],
    'остатки склада': [managers, `/inventory?${q}&limit=20`],
    'журнал операций': [managers, `/inventory/movements?${q}&limit=20`],
    'дашборд': [managers, `/analytics/dashboard?${q}`],
    'показатели': [managers, `/analytics/performance?${q}`],
    'склады': [managers, '/warehouses'],
  };
  /** Exchange with an external system during a mixed run, one request after another. Not part of the 100 requests. */
  let exchange = async () => undefined;
  const exchanged = [];
  /** Body of a write; `done` gets the answer. A route without an entry is a GET. */
  const writes = {};
  if (env.MEASURE_WRITES === '1') {
    const stock = [];
    for (let n = 0, cursor = ''; n < 10 && cursor !== null; n += 1) {
      const answer = await call('GET', `/inventory?${q}&limit=100${cursor && `&cursor=${encodeURIComponent(cursor)}`}`, managers[n]);
      if (answer.status !== 200) throw new Error(`stock: ${answer.status} ${answer.text.slice(0, 300)}`);
      const page = data(answer);
      stock.push(...page.items.map(({ id, productId, quantity }) => ({ id, productId, quantity })));
      cursor = page.nextCursor;
    }
    const key = `inv_${randomBytes(32).toString('base64url')}`;
    await db.query(`INSERT INTO integration_keys (tenant_id, name, key_hash, key_prefix, can_write, created_by)
      SELECT tenant_id, 'measure', $1, $2, true, id FROM users WHERE email = $3`,
    [createHash('sha256').update(key).digest('hex'), key.slice(0, 10), `perf-1@${EMAIL_DOMAIN}`]);
    exchange = async (running) => {
      for (let from = 1; running(); from = (from + 500) % 5000) {
        const items = Array.from({ length: 500 }, (_, n) => ({ sku: `SKU-${from + n}`, name: `Товар ${from + n}`, weight: 2 }));
        exchanged.push(await call('PUT', '/integration/products', null, { items }, { 'X-API-Key': key, 'X-Forwarded-For': '10.0.1.1' }));
        await wait(700); // stays within the limit of one address
      }
    };
    Object.assign(routes, {
      'создать заказ': [managers, '/orders'],
      'создать товар': [managers, '/inventory/products'],
      'корректировка': [managers, '/inventory/adjust'],
    });
    writes['создать заказ'] = () => ({ body: { warehouseId: warehouse,
      items: stock.slice(0, 3).map(({ productId }) => ({ productId, requestedQuantity: 1 })) } });
    writes['создать товар'] = () => ({ body: { sku: `M-${randomUUID()}`, name: 'Замер' } });
    writes['корректировка'] = () => {
      const row = stock.shift(); // one request at a time per row: two would be an honest conflict
      return { body: { inventoryItemId: row.id, warehouseId: warehouse, expectedQuantity: row.quantity, delta: 1, reason: 'Замер' },
        done: (answer) => stock.push({ ...row, quantity: answer.status === 200 ? data(answer).after : row.quantity }) };
    };
  }
  const send = async (name, token) => {
    const { body, done } = writes[name]?.() ?? {};
    const answer = await call(body ? 'POST' : 'GET', routes[name][1], token, body);
    done?.(answer);
    return answer;
  };
  const names = Object.keys(routes);
  /** One request within the limit; when every user has spent the window for this route, waits as a client must. */
  const request = async (name) => {
    const [who, , counter = name] = routes[name];
    let token = budget.take(who, counter);
    for (; !token; token = budget.take(who, counter)) await wait(100);
    return { name, ...(await send(name, token)) };
  };
  /**
   * `PARALLEL` requests are always in flight: the next one starts when one ends. A fast server spends the limit before
   * `seconds` pass; the run ends there, because waiting for the next window would no longer be 100 in parallel.
   */
  const pressure = async (seconds) => {
    const results = [];
    const started = performance.now();
    let n = 0;
    let spent = false;
    const running = () => !spent && performance.now() - started < seconds * 1000;
    const side = exchange(running);
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
      while (running()) {
        const name = names[n++ % names.length];
        const [who, , counter = name] = routes[name];
        const token = budget.take(who, counter);
        if (!token) { spent = true; break; }
        const { status, ms } = await send(name, token);
        results.push({ name, status, ms });
      }
    }));
    const took = (performance.now() - started) / 1000;
    await side;
    return { results, seconds: took, spent };
  };

  const report = { stand: await describeStand(db, budget.limit + 1), backgroundCpuPct: idle.machineCpuPct, rest: [] };
  console.log(report.stand);
  await pressure(3); // warm-up: JIT, pool, caches
  const alone = {};
  for (const name of names) {
    const runs = [];
    for (let i = 0; i < 10; i += 1) runs.push(await request(name));
    const bad = runs.find((r) => r.status < 200 || r.status > 299);
    if (bad) throw new Error(`${name}: ${bad.status} ${bad.text.slice(0, 300)}`); // errors are fast: they would only flatter the numbers
    alone[name] = summary(runs).p50;
  }

  const everything = [];
  let measured = 0;
  for (let run = 1; run <= RUNS; run += 1) {
    await wait(WINDOW_MS); // every run starts with a full window of the limiter
    const { result: { results, seconds, spent }, load } = await observe(db, () => pressure(SECONDS));
    everything.push(...results);
    measured += seconds;
    // Unlike the times, the CPU cost of a request hardly depends on what else the machine does: compare versions by it.
    load.apiCpuMsPerRequest = load.apiCores && Math.round((load.apiCores * seconds * 1e5) / results.length) / 100;
    report.rest.push({ all: summary(results, seconds), load, seconds: Math.round(seconds * 10) / 10, limitSpent: spent,
      routes: Object.fromEntries(names.map((name) => [name, summary(results.filter((r) => r.name === name), seconds)])) });
    console.log(`REST, прогон ${run}/${RUNS}`, { ...report.rest.at(-1).all, ...load, seconds, limitSpent: spent });
  }
  const p95 = report.rest.map((r) => r.all.p95);
  report.verdict = { p95Median: median(p95), p95Worst: Math.max(...p95), ok: report.rest.every((r) => r.all.p95 <= TARGET_MS && !r.all.errors) };
  report.routes = Object.fromEntries(['ВСЕ', ...names].map((name) => {
    const s = summary(everything.filter((r) => name === 'ВСЕ' || r.name === name), measured);
    return [name, { ...s, alone: alone[name] }];
  }));
  console.table(report.routes);
  if (exchanged.length) console.log('Обмен товаров под нагрузкой, по 500 за запрос', (report.exchange = summary(exchanged)));

  if (env.MEASURE_ONLY !== 'rest') {
    await wait(WINDOW_MS);
    const bursts = [];
    for (let i = 0; i < 10; i += 1) {
      bursts.push(...(await Promise.all(Array.from({ length: PARALLEL }, (_, n) => request(names[n % names.length])))));
      await wait(300);
    }
    report.bursts = summary(bursts);
    console.log(`Залпы: 10 по ${PARALLEL} одновременных запросов`, report.bursts);
    await wait(WINDOW_MS);
    report.sessions = await liveSessions(env.MEASURE_WRITES === '1' ? db : null, tokens, (n) => names.filter((name) => !writes[name] && (n < 20) === (routes[name][0] === managers)).map((name) => routes[name][1]));
    console.log(`${SESSIONS} сессий с открытым каналом событий, запрос в секунду от каждой`, report.sessions);
    report.sync = await terminalSync(tokens[49]);
    console.log('Синхронизация терминала', report.sync);
  }

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(`${OUT}.json`, JSON.stringify(report, null, 2));
  fs.writeFileSync(`${OUT}.md`, markdown(report));
  console.log(`\n${OUT}.json\n${OUT}.md`);
  await db?.end();
}

async function liveSessions(db, tokens, urlsOf) {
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
  /** All rights narrowed and widened again in one statement each: the API must read each open session once per change. */
  const changeRights = async () => {
    for (let i = 0; i < 10; i += 1) {
      await wait((SECONDS * 1000) / 12);
      await db.query(`UPDATE users SET read_warehouse_ids = ${i % 2 ? 'NULL' : `(SELECT array_agg(id) FROM warehouses w WHERE w.tenant_id = users.tenant_id)`}
        WHERE email LIKE 'perf-%'`);
    }
  };
  await Promise.all([db && changeRights(), ...tokens.map(async (token, n) => {
    await wait(n * 20);
    const urls = urlsOf(n);
    for (let i = 0; Date.now() < until; i += 1) {
      live.push(await call('GET', urls[i % urls.length], token));
      await wait(1000);
    }
  })]);
  const result = { ...summary(live), lost: lost.length };
  sockets.forEach((socket) => socket.disconnect());
  return result;
}

/** Reconnect of a terminal: the task pull, then the whole outbox in batches of 50 (SyncEngine.MAX_BATCH), in order. */
async function terminalSync(worker) {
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
  const pullMs = Math.round(performance.now() - pullStarted);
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
  return { operations: operations.length, pushMs: Math.round(performance.now() - pushStarted), tasks: tasks.length, pullMs, outcomes };
}

module.exports = { Budget, summary };
if (require.main === module) main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
