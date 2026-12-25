// Real backup/restore drill: pg_dump -Fc of a local test database -> pg_restore into inventum_restore_test,
// then a read-only comparison of both databases. Never prints secrets; passwords go via PGPASSWORD only.
// Usage: node scripts/dev/backup-restore.cjs [--source inventum_r05_upgrade_test] [--force] [--verify-only]
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { Client } = require('pg');
const { APP_ROLE, PROJECT_PG_PORT, marker, parseEnvFile, loadLocalEnv, checkLocalEnv } = require('./local-env.cjs');

const root = path.resolve(__dirname, '..', '..');
const repo = path.resolve(root, '..');
const TARGET = 'inventum_restore_drill_test';
const PG_BIN_CANDIDATES = [path.join(repo, '.local-infra', 'pg', 'bin'), 'D:\\PostgreSQL\\17\\bin']; // client tools only

function findTool(name) {
  for (const dir of PG_BIN_CANDIDATES) {
    const f = path.join(dir, `${name}${process.platform === 'win32' ? '.exe' : ''}`);
    if (fs.existsSync(f)) return f;
  }
  throw new Error(`${name} not found in ${PG_BIN_CANDIDATES.join(' | ')}`);
}

// Pure guard (unit-tested): the target must be the dedicated restore database and differ from the source.
function checkPlan({ source, target, force, targetIsEmpty }) {
  const problems = [];
  if (target !== TARGET) problems.push(`target must be ${TARGET}`);
  if (source === target) problems.push('source and target must differ');
  if (!targetIsEmpty && !force) problems.push('target is not empty; refusing without --force');
  return problems;
}

// The owner role is subject to row-level security: without this a dump fails and a comparison sees no rows.
const ALL_ROWS = '-c app.system=on';

const connect = async (env, database) => {
  const c = new Client({ host: '127.0.0.1', port: PROJECT_PG_PORT, user: env.DB_USER, password: env.DB_PASSWORD, database, connectionTimeoutMillis: 5000, options: ALL_ROWS });
  await c.connect();
  return c;
};
const dbMarker = async (c) => (await c.query("select shobj_description(oid,'pg_database') m from pg_database where datname = current_database()")).rows[0].m;

async function snapshot(c) {
  await c.query('begin read only');
  const out = {};
  out.columns = (await c.query(`select table_name||'.'||column_name||':'||data_type||':'||is_nullable||':'||coalesce(column_default,'') v from information_schema.columns where table_schema='public' order by 1`)).rows.map((r) => r.v);
  out.indexes = (await c.query(`select indexdef v from pg_indexes where schemaname='public' order by 1`)).rows.map((r) => r.v);
  out.constraints = (await c.query(`select conrelid::regclass||'.'||conname||':'||pg_get_constraintdef(oid) v from pg_constraint where connamespace='public'::regnamespace order by 1`)).rows
    // PG16/17 deparse array-CHECKs with different cast/paren placement; compare without casts and parentheses.
    .map((r) => r.v.replace(/::(character varying|text)(\[\])?/g, '').replace(/[()]/g, ''));
  out.policies = (await c.query(`select c.relname||':'||c.relrowsecurity||':'||c.relforcerowsecurity||':'||coalesce(string_agg(p.polname||pg_get_expr(p.polqual,p.polrelid)||pg_get_expr(p.polwithcheck,p.polrelid),'|' order by p.polname),'') v from pg_class c left join pg_policy p on p.polrelid=c.oid where c.relnamespace='public'::regnamespace and c.relkind='r' group by c.oid order by 1`)).rows.map((r) => r.v);
  const tables = (await c.query(`select table_name t from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1`)).rows.map((r) => r.t);
  out.rows = {}; out.hash = {}; out.perTenant = {};
  for (const t of tables) {
    out.rows[t] = Number((await c.query(`select count(*) n from "${t}"`)).rows[0].n);
    out.hash[t] = (await c.query(`select md5(coalesce(string_agg(x::text,'|' order by x::text),'')) h from "${t}" x`)).rows[0].h;
    const hasTenant = (await c.query(`select 1 from information_schema.columns where table_schema='public' and table_name=$1 and column_name='tenant_id'`, [t])).rowCount;
    if (hasTenant) out.perTenant[t] = JSON.stringify((await c.query(`select tenant_id::text k, count(*)::int n from "${t}" group by 1 order by 1`)).rows);
  }
  const q = async (sql) => JSON.stringify((await c.query(sql)).rows);
  out.named = {
    stock: await q('select tenant_id::text, sum(quantity)::text q from inventory_items group by 1 order by 1'),
    shipments: await q('select tenant_id::text, count(*)::int n from order_shipments group by 1 order by 1'),
    picks: await q('select tenant_id::text, count(*)::int n, sum(shipped_quantity)::text s from order_picks group by 1 order by 1'),
    movements: await q('select tenant_id::text, type::text t, count(*)::int n, sum(quantity)::text q from inventory_movements group by 1,2 order by 1,2'),
    users: await q('select tenant_id::text, count(*)::int n from users group by 1 order by 1'),
    subscriptions: await q('select id::text, subscription_status, activated_at, trial_started_at, trial_ends_at from tenants order by id'),
    migrations: await q('select count(*)::int n from typeorm_migrations'),
    diagnostics: await q('select count(*)::int n from order_reconciliation_diagnostics'),
  };
  await c.query('rollback');
  return out;
}

// Returns [[check, sourceValue, restoreValue, matched]]
function compare(a, b) {
  const rows = [];
  const add = (name, x, y) => rows.push([name, x, y, JSON.stringify(x) === JSON.stringify(y)]);
  for (const k of ['columns', 'indexes', 'constraints', 'policies']) add(`schema:${k}`, `${a[k].length} items`, `${b[k].length} items`), (rows[rows.length - 1][3] = JSON.stringify(a[k]) === JSON.stringify(b[k]));
  for (const t of Object.keys(a.rows)) { add(`rows:${t}`, a.rows[t], b.rows[t]); add(`hash:${t}`, a.hash[t], b.hash[t]); }
  add('tables', Object.keys(a.rows).length, Object.keys(b.rows).length);
  for (const t of Object.keys(a.perTenant)) add(`isolation:${t}`, a.perTenant[t], b.perTenant[t]);
  for (const k of Object.keys(a.named)) add(`named:${k}`, a.named[k], b.named[k]);
  return rows;
}

async function main() {
  const args = process.argv.slice(2);
  const source = args.includes('--source') ? args[args.indexOf('--source') + 1] : 'inventum_r05_upgrade_test';
  const force = args.includes('--force');
  const env = loadLocalEnv(root, 'test');
  for (const db of [source, TARGET]) {
    const p = checkLocalEnv({ ...env, DB_NAME: db }, 'test');
    if (p.length) throw new Error(`GUARD_REFUSED: ${p.join('; ')}`);
  }
  const admin = parseEnvFile(fs.readFileSync(path.join(root, '.env.test'), 'utf8'));
  const pgEnv = { ...process.env, PGPASSWORD: env.DB_PASSWORD, PGOPTIONS: ALL_ROWS };
  const dumpFile = path.join(repo, 'artifacts', 'backups', `${source}-${new Date().toISOString().replace(/[:.]/g, '-')}.dump`);

  const src = await connect(env, source);
  if ((await dbMarker(src)) !== marker('test')) throw new Error(`GUARD_REFUSED: ${source} lacks marker ${marker('test')}`);

  if (!args.includes('--verify-only')) {
    // The restore database is created by the cluster admin role (same as setup-local-db.cjs), owned by the app role.
    const a = await connect({ DB_USER: admin.DB_USER, DB_PASSWORD: admin.DB_PASSWORD }, 'postgres');
    if (!(await a.query('select 1 from pg_database where datname=$1', [TARGET])).rowCount) {
      await a.query(`create database ${TARGET} owner ${APP_ROLE}`);
      console.log(`created database ${TARGET}`);
    }
    await a.query(`comment on database ${TARGET} is '${marker('test')}'`);
    await a.end();
    const t0 = await connect(env, TARGET);
    if ((await dbMarker(t0)) !== marker('test')) throw new Error('GUARD_REFUSED: target marker mismatch');
    const targetIsEmpty = (await t0.query(`select count(*)::int n from pg_class c join pg_namespace s on s.oid=c.relnamespace where s.nspname='public'`)).rows[0].n === 0;
    const problems = checkPlan({ source, target: TARGET, force, targetIsEmpty });
    if (problems.length) throw new Error(`REFUSED: ${problems.join('; ')}`);
    if (!targetIsEmpty) await t0.query('drop schema public cascade; create schema public');
    await t0.end();

    fs.mkdirSync(path.dirname(dumpFile), { recursive: true });
    const dump = spawnSync(findTool('pg_dump'), ['-Fc', '--enable-row-security', '-h', '127.0.0.1', '-p', String(PROJECT_PG_PORT), '-U', APP_ROLE, '-d', source, '-f', dumpFile], { env: pgEnv, encoding: 'utf8' });
    if (dump.status !== 0) throw new Error(`pg_dump failed: ${dump.stderr}`);
    console.log(`dump ok: ${path.relative(repo, dumpFile)} (${fs.statSync(dumpFile).size} bytes)`);
    // PG17 client emits "SET transaction_timeout" (unknown to the 16 server): pg_restore renders SQL, that line is
    // dropped, psql applies it in one transaction. shortcut: remove once a 16.x pg_restore is in .local-infra/pg/bin.
    const conn = ['-h', '127.0.0.1', '-p', String(PROJECT_PG_PORT), '-U', APP_ROLE];
    const rest = spawnSync(findTool('pg_restore'), ['--no-owner', '-f', '-', dumpFile], { env: pgEnv, encoding: 'utf8', maxBuffer: 1 << 28 });
    if (rest.status !== 0) throw new Error(`pg_restore failed: ${rest.stderr}`);
    const sql = rest.stdout.split(/\r?\n/).filter((l) => !l.startsWith('SET transaction_timeout')).join('\n');
    const apply = spawnSync(findTool('psql'), [...conn, '-d', TARGET, '-q', '-v', 'ON_ERROR_STOP=1', '-1'], { env: pgEnv, encoding: 'utf8', input: sql, maxBuffer: 1 << 28 });
    if (apply.status !== 0) throw new Error(`restore apply failed: ${apply.stderr}`);
    console.log('restore ok');
  }

  const dst = await connect(env, TARGET);
  const [s, d] = [await snapshot(src), await snapshot(dst)];
  await src.end(); await dst.end();
  const rows = compare(s, d);
  for (const [n, x, y, ok] of rows) console.log(`${ok ? 'MATCH   ' : 'MISMATCH'} ${n}  src=${String(x).slice(0, 70)}  restore=${String(y).slice(0, 70)}`);
  const bad = rows.filter((r) => !r[3]).length;
  console.log(`checks: ${rows.length}, mismatches: ${bad}`);
  process.exit(bad ? 1 : 0);
}

if (require.main === module) main().catch((e) => { console.error(String(e.message || e).replace(/password=\S+/gi, 'password=***')); process.exit(2); });
module.exports = { checkPlan, compare, snapshot, TARGET };
