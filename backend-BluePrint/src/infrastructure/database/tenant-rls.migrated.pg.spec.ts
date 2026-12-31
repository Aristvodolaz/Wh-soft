import { randomUUID } from 'crypto';
import { AddressInfo } from 'net';
import { Controller, Get, INestApplication, Req, UseGuards } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { AuthGuard } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { DataSource } from 'typeorm';
import jwtConfig from '../../config/jwt.config';
import { AuthModule } from '../../modules/auth/auth.module';
import { runAsSystem, runAsTenant, runRequest } from '../../shared/database/tenant-context';
import { checkDatabaseRole } from './database-role';
import { DatabaseModule } from './database.module';

/**
 * Row-level security under an ordinary database role, created by scripts/deploy.ts.
 * Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings of a superuser, a migrated *_test database.
 */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;
const ROLE = 'sec_app';
const SECRET = 'rls-test-secret-rls-test-secret-0001';

const SEEN = `SELECT coalesce(array_agg(DISTINCT tenant_id::text), '{}') AS seen FROM users`;

@Controller('probe')
@UseGuards(AuthGuard('jwt'))
class ProbeController {
  constructor(private readonly db: DataSource) {}

  /** Reads outside and inside transactions, one of them rolled back. */
  @Get()
  async seen(@Req() req: { user: { tenantId: string } }) {
    const plain = (await this.db.query(SEEN))[0].seen;
    const parallel = await Promise.all([1, 2].map(() => this.db.query(SEEN)));
    const committed = await this.db.transaction(async (m) => (await m.query(SEEN))[0].seen);
    let inRolledBack: string[] = [];
    await this.db
      .transaction(async (m) => {
        inRolledBack = (await m.query(SEEN))[0].seen;
        throw new Error('rollback');
      })
      .catch(() => undefined);
    const after = (await this.db.query(SEEN))[0].seen;
    const all = [plain, ...parallel.map((r) => r[0].seen), committed, inRolledBack, after].map(
      (s) => s.join(),
    );
    return { tenantId: req.user.tenantId, all };
  }
}

describePg('row-level security (PostgreSQL, ordinary role)', () => {
  let owner: DataSource;
  let app: INestApplication;
  let db: DataSource;
  const saved = { ...process.env };
  const [a, b] = [randomUUID(), randomUUID()];
  const users = { [a]: randomUUID(), [b]: randomUUID() };
  const sids = { [a]: randomUUID(), [b]: randomUUID() };

  beforeAll(async () => {
    if (!process.env.ORDERS_PG_DATABASE?.endsWith('_test'))
      throw new Error('ORDERS_PG_DATABASE must end with _test');
    const password = randomUUID();
    Object.assign(process.env, {
      ENV_FILE: '.env.none',
      APP_ENV: 'test',
      DB_HOST: process.env.ORDERS_PG_HOST,
      DB_PORT: process.env.ORDERS_PG_PORT,
      DB_NAME: process.env.ORDERS_PG_DATABASE,
      DB_OWNER_USER: process.env.ORDERS_PG_USER,
      DB_OWNER_PASSWORD: process.env.ORDERS_PG_PASSWORD,
      DB_USER: ROLE,
      DB_PASSWORD: password,
      DB_SSL: 'false',
      DB_POOL_MAX: '3', // fewer connections than parallel requests: every connection serves both organisations
      JWT_SECRET: SECRET,
      JWT_REFRESH_SECRET: `${SECRET}-refresh`,
    });
    await (await import('./scripts/deploy')).deploy();

    owner = new DataSource({
      type: 'postgres',
      host: process.env.ORDERS_PG_HOST,
      port: Number(process.env.ORDERS_PG_PORT),
      database: process.env.ORDERS_PG_DATABASE,
      username: process.env.ORDERS_PG_USER,
      password: process.env.ORDERS_PG_PASSWORD,
    });
    await owner.initialize();
    for (const id of [a, b]) {
      await owner.query(
        `INSERT INTO tenants (id, name, slug, subscription_status) VALUES ($1::uuid, 'T', $1::text, 'ACTIVE')`,
        [id],
      );
      await owner.query(
        `INSERT INTO users (id, tenant_id, email, first_name, last_name, role) VALUES ($1, $2, 'a@a.ru', 'A', 'A', 'MANAGER')`,
        [users[id], id],
      );
      await owner.query(
        `INSERT INTO user_sessions (id, tenant_id, user_id, refresh_hash, expires_at) VALUES ($1::uuid, $2, $3, $1::text, now() + interval '1 hour')`,
        [sids[id], id, users[id]],
      );
    }

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [jwtConfig] }),
        DatabaseModule,
        AuthModule,
      ],
      controllers: [ProbeController],
    }).compile();
    app = moduleRef.createNestApplication({ logger: ['error'] });
    app.use((_req: unknown, _res: unknown, next: () => void) => runRequest(next)); // as in AppModule
    await app.listen(0, '127.0.0.1');
    db = app.get(DataSource);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await owner?.query(`DELETE FROM tenants WHERE id = ANY($1)`, [[a, b]]);
    await owner?.destroy();
    process.env = saved;
  });

  const tenantTables = async (): Promise<{ name: string; key: string }[]> =>
    owner.query(
      `SELECT table_name AS name, column_name AS key FROM information_schema.columns JOIN information_schema.tables USING (table_schema, table_name)
        WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
          AND (column_name = 'tenant_id' OR (table_name = 'tenants' AND column_name = 'id'))
        ORDER BY 1`,
    );

  it('the role is ordinary, and every tenant table forces the policy on its owner too', async () => {
    const errors: string[] = [];
    const log = { warn: (m: string) => errors.push(m), error: (m: string) => errors.push(m) };
    await checkDatabaseRole((sql) => db.query(sql), true, log as never);
    expect(errors).toEqual([]);
    const policies = await owner.query(
      `SELECT tablename FROM pg_policies WHERE policyname = 'tenant_isolation'`,
    );
    expect(policies.map((p: { tablename: string }) => p.tablename).sort()).toEqual(
      (await tenantTables()).map((t) => t.name).sort(),
    );
  });

  it('production refuses a role that bypasses the policies', async () => {
    const log = { warn: jest.fn(), error: jest.fn() };
    await expect(checkDatabaseRole((sql) => owner.query(sql), true, log as never)).rejects.toThrow(
      /bypasses/,
    );
    await checkDatabaseRole((sql) => owner.query(sql), false, log as never);
    expect(log.warn).toHaveBeenCalledWith(expect.stringMatching(/bypasses/));
  });

  it('a kept plan of a repeated statement serves each organisation with its own rows', async () => {
    const hot = `/* prepared */ ${SEEN} WHERE $1::int = 1`;
    for (let i = 0; i < 30; i++) {
      const id = i % 2 ? a : b;
      expect(await runAsTenant(id, () => db.query(hot, [1]))).toEqual([{ seen: [id] }]);
    }
    expect(await db.query(hot, [1])).toEqual([{ seen: [] }]); // no context, no rows
    const kept = await Promise.all(
      [1, 2, 3].map(() => db.query(`SELECT statement FROM pg_prepared_statements`)),
    );
    expect(kept.flat()).toContainEqual({ statement: hot });
  });

  it('production refuses the owner of the tables, its members and an unprotected table', async () => {
    const q = owner.createQueryRunner();
    await q.startTransaction();
    try {
      const [name, member] = [randomUUID(), randomUUID()].map((id) => `wt_role_${id.slice(0, 8)}`);
      const asRole = async (role: string, production = true) => {
        await q.query(`SET LOCAL ROLE ${role}`);
        try {
          await checkDatabaseRole((sql) => q.query(sql), production, { warn: jest.fn() } as never);
          return 'started';
        } catch (error) {
          return (error as Error).message;
        } finally {
          await q.query('RESET ROLE');
        }
      };
      await q.query(`CREATE ROLE ${name}`);
      await q.query(`CREATE ROLE ${member} IN ROLE ${name}`);
      expect(await asRole(name)).toBe('started'); // control: an ordinary role

      await q.query(`CREATE TABLE owned_probe (id int)`);
      await q.query(`ALTER TABLE owned_probe OWNER TO ${name}`);
      expect(await asRole(name)).toMatch(/owns the tables/);
      expect(await asRole(member)).toMatch(/owns the tables/);
      expect(await asRole(name, false)).toBe('started'); // a developer may run as the owner

      await q.query(`DROP TABLE owned_probe`);
      await q.query(`CREATE TABLE open_probe (tenant_id uuid)`);
      expect(await asRole(name)).toMatch(/without row-level security: open_probe/);
    } finally {
      await q.rollbackTransaction();
      await q.release();
    }
  });

  it('the API role cannot rewrite the platform audit log or the migration list', async () => {
    const [rights] = await owner.query(
      `SELECT has_table_privilege($1, 'platform_audit_log', 'INSERT') AS audit_insert,
              has_table_privilege($1, 'platform_audit_log', 'UPDATE, DELETE, TRUNCATE') AS audit_change,
              has_table_privilege($1, 'typeorm_migrations', 'INSERT, UPDATE, DELETE') AS migrations_change`,
      [ROLE],
    );
    expect(rights).toEqual({ audit_insert: true, audit_change: false, migrations_change: false });
  });

  it('hides and protects the rows of another organisation in every tenant table', async () => {
    const tables = await tenantTables();
    expect(tables.length).toBeGreaterThan(30);
    const problems: string[] = [];
    for (const { name, key } of tables) {
      const q = owner.createQueryRunner();
      await q.startTransaction();
      try {
        // One row per organisation in any table: without checks, foreign keys and triggers, only in this transaction.
        for (const { c } of await q.query(
          `SELECT quote_ident(conname) AS c FROM pg_constraint WHERE conrelid = $1::regclass AND contype = 'c'`,
          [name],
        )) {
          await q.query(`ALTER TABLE ${name} DROP CONSTRAINT ${c}`);
        }
        await q.query(`SET LOCAL session_replication_role = replica`);
        const columns: { column: string; value: string }[] = await q.query(
          `SELECT quote_ident(column_name) AS column,
                  CASE WHEN data_type = 'uuid' THEN 'gen_random_uuid()'
                       WHEN data_type = 'ARRAY' THEN quote_literal('{}')
                       WHEN data_type LIKE 'json%' THEN quote_literal('{}')
                       WHEN data_type LIKE 'timestamp%' OR data_type = 'date' THEN 'now()'
                       WHEN data_type = 'boolean' THEN 'false'
                       WHEN data_type = 'tsvector' THEN quote_literal('')
                       WHEN data_type LIKE 'character%' OR data_type = 'text' THEN format('left(md5(random()::text), %s)', least(character_maximum_length, 32))
                       WHEN data_type = 'USER-DEFINED' THEN format('(enum_range(NULL::%I))[1]', udt_name)
                       ELSE '1' END AS value
             FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = $1 AND column_name <> $2
              AND is_nullable = 'NO' AND is_generated = 'NEVER' AND is_identity = 'NO'
              AND (column_default IS NULL OR data_type = 'uuid')`,
          [name, key],
        );
        const [ta, tb] = [randomUUID(), randomUUID()];
        for (const id of [ta, tb]) {
          await q.query(
            `INSERT INTO ${name} (${[key, ...columns.map((c) => c.column)].join()}) VALUES (${[`'${id}'`, ...columns.map((c) => c.value)].join()})`,
          );
        }
        await q.query(`SET LOCAL ROLE ${ROLE}`);
        const count = async (id: string) =>
          (await q.query(`SELECT count(*)::int AS n FROM ${name} WHERE ${key} = $1`, [id]))[0].n;
        const refused = async (sql: string) => {
          await q.query('SAVEPOINT s');
          const code = await q.query(sql).then(
            () => 'accepted',
            (e: { code: string }) => e.code,
          );
          await q.query('ROLLBACK TO SAVEPOINT s');
          return code === '42501';
        };
        const check = (ok: boolean, what: string) => ok || problems.push(`${name}: ${what}`);

        check(
          (await q.query(`SELECT count(*)::int AS n FROM ${name}`))[0].n === 0,
          'rows without a context',
        );
        check(
          await refused(`INSERT INTO ${name} (${key}) VALUES ('${ta}')`),
          'insert without a context',
        );
        await q.query(`SELECT set_config('app.tenant_id', $1, true)`, [ta]);
        check((await count(ta)) === 1, 'own row is not visible');
        check((await count(tb)) === 0, 'foreign row is visible');
        check(
          (await q.query(`UPDATE ${name} SET ${key} = ${key} WHERE ${key} = $1`, [tb]))[1] === 0,
          'foreign row updated',
        );
        check(
          (await q.query(`DELETE FROM ${name} WHERE ${key} = $1`, [tb]))[1] === 0,
          'foreign row deleted',
        );
        check(
          await refused(`UPDATE ${name} SET ${key} = '${tb}'`),
          'own row moved to another organisation',
        );
        check(
          await refused(`INSERT INTO ${name} (${key}) VALUES ('${tb}')`),
          'insert for another organisation',
        );
        check(
          !(await refused(`INSERT INTO ${name} (${key}) VALUES ('${ta}')`)),
          'own insert refused by the policy',
        ); // control
      } catch (error) {
        problems.push(`${name}: ${(error as Error).message}`);
      } finally {
        await q.rollbackTransaction();
        await q.release();
      }
    }
    expect(problems).toEqual([]);
  }, 60_000);

  it('shows nothing without a context and everything only to the system context', async () => {
    expect((await db.query(SEEN))[0].seen).toEqual([]);
    expect((await runAsTenant(a, () => db.query(SEEN)))[0].seen).toEqual([a]);
    expect((await runAsSystem(() => db.query(SEEN)))[0].seen).toEqual(
      expect.arrayContaining([a, b]),
    );
    expect((await db.query(SEEN))[0].seen).toEqual([]);
  });

  it('a rollback does not bring back the context of an earlier caller', async () => {
    const q = db.createQueryRunner(); // one connection for the whole case
    await q.connect();
    const seen = async () => (await q.query(SEEN))[0].seen;
    try {
      await runAsSystem(() => q.startTransaction());
      await runAsTenant(a, async () => {
        await seen(); // set_config inside the transaction: the rollback returns the session to the system context
        await q.rollbackTransaction();
        expect(await seen()).toEqual([a]);
      });

      await runAsTenant(a, async () => {
        await q.startTransaction();
        await q.query('SAVEPOINT s');
        await runAsSystem(seen);
        await q.query('ROLLBACK TO SAVEPOINT s');
        expect(await seen()).toEqual([a]);
        await expect(q.query('SELECT broken')).rejects.toThrow();
        await runAsTenant(b, () => expect(q.query(SEEN)).rejects.toThrow(/aborted/)); // context change in a failed transaction
        await q.rollbackTransaction();
      });
      expect(await runAsTenant(b, seen)).toEqual([b]);
      expect(await seen()).toEqual([]);
    } finally {
      await q.release();
    }
  });

  it('asks for the context only when it changes', async () => {
    const q = db.createQueryRunner();
    const connection = await q.connect();
    const sent = jest.spyOn(connection.connection, 'parse');
    try {
      await runAsTenant(a, async () => {
        await q.query('SELECT 1 WHERE $1', [true]);
        await q.startTransaction();
        await q.query('SELECT 1 WHERE $1', [true]);
        await q.commitTransaction();
        await q.query('SELECT 1 WHERE $1', [true]);
      });
      expect(
        sent.mock.calls.filter(([m]) => /set_config/.test((m as { text: string }).text)).length,
      ).toBeLessThanOrEqual(1);
      expect(
        sent.mock.calls.filter(([m]) => /WHERE \$1/.test((m as { text: string }).text)),
      ).toHaveLength(3);
    } finally {
      sent.mockRestore();
      await q.release();
    }
  });

  it('parallel requests of two organisations over HTTP never see each other', async () => {
    const jwt = new JwtService({});
    const token = (id: string) =>
      jwt.sign(
        { sub: users[id], tenantId: id, sid: sids[id], typ: 'access' },
        { secret: SECRET, expiresIn: '5m' },
      );
    const url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}/probe`;
    const answers = await Promise.all(
      Array.from({ length: 200 }, async (_, i) => {
        const id = i % 2 ? a : b;
        const res = await fetch(url, { headers: { Authorization: `Bearer ${token(id)}` } });
        return {
          id,
          status: res.status,
          body: (await res.json()) as { tenantId: string; all: string[] },
        };
      }),
    );
    for (const { id, status, body } of answers) {
      expect(status).toBe(200);
      expect(body).toEqual({ tenantId: id, all: Array(6).fill(id) });
    }
    // A session of A presented with the organisation of B finds nothing.
    const mixed = jwt.sign(
      { sub: users[a], tenantId: b, sid: sids[a], typ: 'access' },
      { secret: SECRET },
    );
    expect((await fetch(url, { headers: { Authorization: `Bearer ${mixed}` } })).status).toBe(401);
    expect((await db.query(SEEN))[0].seen).toEqual([]);
  }, 60_000);
});
