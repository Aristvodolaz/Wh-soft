import * as bcrypt from 'bcryptjs';
import { AppException } from '../../../shared/exceptions/app.exception';
import {
  addEmployeeShift,
  assertAssignable,
  changeEmployeeRole,
  createEmployee,
  deactivateEmployee,
  findActiveLogin,
  listAvailable,
  updateEmployeeProfile,
} from './employee-admin';
import { Sql } from '../../inventory/application/services/stock-move';

interface PgClient {
  connect(): Promise<void>;
  query(text: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
  end(): Promise<void>;
}

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Client } = require('pg') as { Client: new (config: object) => PgClient };

/** Isolated test database only. Settings come from the environment; there are no defaults. */
const REQUIRED_PG_ENV = [
  'STOCK_PG_PORT',
  'STOCK_PG_DATABASE',
  'STOCK_PG_USER',
  'STOCK_PG_PASSWORD',
] as const;
if (process.env.RUN_STOCK_PG === '1') {
  for (const key of REQUIRED_PG_ENV) {
    if (!process.env[key]) throw new Error(`${key} is required when RUN_STOCK_PG=1`);
  }
  if (!process.env.STOCK_PG_DATABASE!.endsWith('_test')) {
    throw new Error('STOCK_PG_DATABASE must be a test database (name ends with _test)');
  }
}
const DB = {
  host: '127.0.0.1',
  port: Number(process.env.STOCK_PG_PORT),
  database: process.env.STOCK_PG_DATABASE!,
  user: process.env.STOCK_PG_USER!,
  password: process.env.STOCK_PG_PASSWORD!,
};

const TENANT = '00000000-0000-4000-8000-000000000161';
const OTHER = '00000000-0000-4000-8000-000000000162';
const ACTOR = '00000000-0000-4000-8000-000000000163';
const WORKER = '00000000-0000-4000-8000-000000000164';
const WAREHOUSE = '00000000-0000-4000-8000-000000000165';
const OTHER_WH = '00000000-0000-4000-8000-000000000166';
const SHIFT = '00000000-0000-4000-8000-000000000167';
const SESSION = '00000000-0000-4000-8000-000000000168';

function sqlOf(client: PgClient): Sql {
  return {
    async query(text, params) {
      const result = await client.query(text, params);
      return result.rows;
    },
  };
}

const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;

describePg('postgres employees', () => {
  let admin: PgClient;

  beforeAll(async () => {
    if (!DB.database.endsWith('_test')) throw new Error('refusing a non-test database');
    const client = new Client({ ...DB, connectionTimeoutMillis: 3000 });
    await client.connect();
    const who = await client.query('SELECT current_database() AS db');
    if (who.rows[0].db !== DB.database) throw new Error(`connected to ${String(who.rows[0].db)}`);
    admin = client;
    await admin.query('DROP SCHEMA IF EXISTS bp16 CASCADE');
    await admin.query('CREATE SCHEMA bp16');
    await admin.query('SET search_path TO bp16');
    await admin.query(`CREATE TABLE users (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      email varchar(255),
      password_hash varchar(255),
      pin_hash varchar(255),
      first_name varchar(100) NOT NULL,
      last_name varchar(100) NOT NULL,
      role varchar(30) NOT NULL,
      is_active boolean NOT NULL DEFAULT true,
      read_warehouse_ids uuid[],
      UNIQUE (tenant_id, email)
    )`);
    await admin.query(`CREATE TABLE user_sessions (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      user_id uuid NOT NULL,
      revoked_at timestamptz
    )`);
    await admin.query(`CREATE TABLE warehouses (id uuid PRIMARY KEY, tenant_id uuid NOT NULL)`);
    await admin.query(`INSERT INTO warehouses VALUES ($1, $2), ($3, $4)`, [
      WAREHOUSE,
      TENANT,
      OTHER_WH,
      OTHER,
    ]);
    await admin.query(`CREATE TABLE employee_warehouses (
      tenant_id uuid NOT NULL,
      user_id uuid NOT NULL,
      warehouse_id uuid NOT NULL,
      PRIMARY KEY (tenant_id, user_id, warehouse_id)
    )`);
    await admin.query(`CREATE TABLE employee_shifts (
      id uuid PRIMARY KEY,
      tenant_id uuid NOT NULL,
      user_id uuid NOT NULL,
      warehouse_id uuid NOT NULL,
      starts_at timestamptz NOT NULL,
      ends_at timestamptz NOT NULL
    )`);
    await admin.query(`CREATE TABLE admin_actions (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id uuid NOT NULL,
      actor_id uuid NOT NULL,
      action varchar(40) NOT NULL,
      target_id uuid NOT NULL,
      detail jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
    // The policy re-reads the actor inside the transaction, so the actor is a real tenant admin.
    await admin.query(
      `INSERT INTO users (id, tenant_id, email, first_name, last_name, role) VALUES ($1, $2, 'actor@example.com', 'A', 'A', 'SUPER_ADMIN')`,
      [ACTOR, TENANT],
    );
  });

  afterAll(async () => {
    await admin?.end();
  });

  it('creates a login, changes role without a profile edit, and deactivation revokes access', async () => {
    const sql = sqlOf(admin);
    await createEmployee(sql, {
      id: WORKER,
      tenantId: TENANT,
      actorId: ACTOR,
      email: 'Worker@Example.com',
      password: 'secret-pass',
      pin: '1234',
      firstName: 'Ada',
      lastName: 'Lovelace',
      role: 'WORKER',
      warehouseId: WAREHOUSE,
    });
    const login = await findActiveLogin(sql, { tenantId: TENANT, email: 'worker@example.com' });
    expect(login?.id).toBe(WORKER);
    expect(login?.role).toBe('WORKER');
    expect(await bcrypt.compare('secret-pass', login!.passwordHash)).toBe(true);
    expect(await bcrypt.compare('1234', login!.pinHash!)).toBe(true);

    // A repeated CSV import: the address is known, so the person, the role and the password stay.
    await expect(
      createEmployee(sql, {
        id: '00000000-0000-4000-8000-00000000eeee',
        tenantId: TENANT,
        actorId: ACTOR,
        email: ' WORKER@example.com ',
        password: 'other-pass',
        firstName: 'Other',
        lastName: 'Person',
        role: 'MANAGER',
        warehouseId: WAREHOUSE,
      }),
    ).rejects.toMatchObject({ response: { code: 'ALREADY_EXISTS' } });
    expect(await findActiveLogin(sql, { tenantId: TENANT, email: 'worker@example.com' })).toEqual(
      login,
    );

    await updateEmployeeProfile(sql, {
      tenantId: TENANT,
      actorId: ACTOR,
      userId: WORKER,
      firstName: 'Augusta',
      lastName: 'Lovelace',
    });
    const afterProfile = await admin.query(`SELECT first_name, role FROM users WHERE id = $1`, [
      WORKER,
    ]);
    expect(afterProfile.rows[0]).toMatchObject({ first_name: 'Augusta', role: 'WORKER' });

    await changeEmployeeRole(sql, {
      tenantId: TENANT,
      actorId: ACTOR,
      userId: WORKER,
      role: 'MANAGER',
    });
    await expect(
      changeEmployeeRole(sql, { tenantId: OTHER, actorId: ACTOR, userId: WORKER, role: 'ANALYST' }),
    ).rejects.toBeInstanceOf(AppException);
    const afterRole = await admin.query(`SELECT role FROM users WHERE id = $1`, [WORKER]);
    expect(afterRole.rows[0].role).toBe('MANAGER');
    const actions = await admin.query(
      `SELECT action FROM admin_actions WHERE target_id = $1 ORDER BY action`,
      [WORKER],
    );
    expect(actions.rows.map((row) => row.action)).toEqual(['CREATE', 'PROFILE', 'ROLE']);

    await admin.query(`INSERT INTO user_sessions (id, tenant_id, user_id) VALUES ($1, $2, $3)`, [
      SESSION,
      TENANT,
      WORKER,
    ]);
    await addEmployeeShift(sql, {
      id: SHIFT,
      tenantId: TENANT,
      actorId: ACTOR,
      userId: WORKER,
      warehouseId: WAREHOUSE,
      startsAt: '2026-06-01T08:00:00.000Z',
      endsAt: '2026-06-01T16:00:00.000Z',
    });
    expect(
      await listAvailable(sql, {
        tenantId: TENANT,
        warehouseId: WAREHOUSE,
        at: '2026-06-01T09:00:00.000Z',
      }),
    ).toEqual([WORKER]);
    expect(
      await listAvailable(sql, {
        tenantId: TENANT,
        warehouseId: WAREHOUSE,
        at: '2026-06-01T17:00:00.000Z',
      }),
    ).toEqual([]);

    await deactivateEmployee(sql, { tenantId: TENANT, actorId: ACTOR, userId: WORKER });
    expect(
      await findActiveLogin(sql, { tenantId: TENANT, email: 'worker@example.com' }),
    ).toBeNull();
    const session = await admin.query(`SELECT revoked_at FROM user_sessions WHERE id = $1`, [
      SESSION,
    ]);
    expect(session.rows[0].revoked_at).toBeTruthy();
    await expect(
      assertAssignable(sql, { tenantId: TENANT, userId: WORKER, warehouseId: WAREHOUSE }),
    ).rejects.toThrow(/inactive/);
  });

  it('refuses a foreign tenant and a warehouse the employee is not on', async () => {
    const sql = sqlOf(admin);
    await expect(
      assertAssignable(sql, { tenantId: OTHER, userId: WORKER, warehouseId: WAREHOUSE }),
    ).rejects.toBeInstanceOf(AppException);
    await admin.query(`UPDATE users SET is_active = true WHERE id = $1`, [WORKER]);
    await expect(
      assertAssignable(sql, { tenantId: TENANT, userId: WORKER, warehouseId: OTHER_WH }),
    ).rejects.toThrow(/warehouse/);
  });

  it('two admins demoting each other concurrently leave one active SUPER_ADMIN', async () => {
    const RACE = '00000000-0000-4000-8000-000000000170';
    const A1 = '00000000-0000-4000-8000-000000000171';
    const A2 = '00000000-0000-4000-8000-000000000172';
    for (const id of [A1, A2]) {
      await admin.query(
        `INSERT INTO users (id, tenant_id, email, first_name, last_name, role) VALUES ($1, $2, $3, 'R', 'R', 'SUPER_ADMIN')`,
        [id, RACE, `${id}@example.com`],
      );
    }
    const other = new Client({ ...DB, connectionTimeoutMillis: 3000 });
    await other.connect();
    try {
      await other.query('SET search_path TO bp16');
      await admin.query('BEGIN');
      await other.query('BEGIN');
      await changeEmployeeRole(sqlOf(admin), {
        tenantId: RACE,
        actorId: A1,
        userId: A2,
        role: 'MANAGER',
      });
      const second = changeEmployeeRole(sqlOf(other), {
        tenantId: RACE,
        actorId: A2,
        userId: A1,
        role: 'MANAGER',
      }).then(
        () => 'ok',
        (err: unknown) => err,
      );
      await new Promise((r) => setTimeout(r, 300)); // second transaction is now waiting on the admin row locks
      await admin.query('COMMIT');
      const outcome = await second;
      await other.query(outcome === 'ok' ? 'COMMIT' : 'ROLLBACK');
      expect(outcome).toBeInstanceOf(AppException);
      const left = await admin.query(
        `SELECT id FROM users WHERE tenant_id = $1 AND role = 'SUPER_ADMIN' AND is_active = true`,
        [RACE],
      );
      expect(left.rows.map((r) => r.id)).toEqual([A1]);
    } finally {
      await other.end();
    }
  });
});
