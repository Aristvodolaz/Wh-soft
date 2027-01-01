import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';

/**
 * An installation from scratch and an upgrade with data, as the migrate service runs them, in a database of their own.
 * Gate: RUN_STOCK_PG=1 and ORDERS_PG_* settings of a superuser.
 */
const describePg = process.env.RUN_STOCK_PG === '1' ? describe : describe.skip;
const ROLE = 'deploy_check_api';

describePg('deploy (PostgreSQL)', () => {
  const database = `deploy_${randomUUID().slice(0, 8)}_test`;
  const saved = { ...process.env };
  const password = randomUUID();
  let admin: DataSource;
  let owner: DataSource;
  let deploy: () => Promise<void>;

  const connect = (db?: string, user?: string, applicationName = 'deploy-spec') =>
    new DataSource({
      type: 'postgres',
      host: saved.ORDERS_PG_HOST,
      port: Number(saved.ORDERS_PG_PORT),
      username: user ?? saved.ORDERS_PG_USER,
      password: user ? password : saved.ORDERS_PG_PASSWORD,
      database: db ?? saved.ORDERS_PG_DATABASE,
      applicationName,
      extra: { options: '-c app.system=on', idleTimeoutMillis: 0 },
    }).initialize();
  const value = async (sql: string) => Object.values((await owner.query(sql))[0])[0];
  const applied = () => value('SELECT count(*)::int FROM typeorm_migrations');

  beforeAll(async () => {
    admin = await connect();
    await admin.query(`CREATE DATABASE ${database} TEMPLATE template0`);
    owner = await connect(database);
    Object.assign(process.env, {
      ENV_FILE: '.env.none',
      APP_ENV: 'test',
      DB_HOST: saved.ORDERS_PG_HOST,
      DB_PORT: saved.ORDERS_PG_PORT,
      DB_NAME: database,
      DB_OWNER_USER: saved.ORDERS_PG_USER,
      DB_OWNER_PASSWORD: saved.ORDERS_PG_PASSWORD,
      DB_USER: ROLE,
      DB_PASSWORD: password,
      DB_SSL: 'false',
    });
    ({ deploy } = await import('./deploy'));
    jest.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterAll(async () => {
    await owner?.destroy();
    await admin?.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await admin?.query(`DROP ROLE IF EXISTS ${ROLE}`);
    await admin?.destroy();
    process.env = saved;
    jest.restoreAllMocks();
  });

  it('installs from scratch, a second run applies nothing', async () => {
    await deploy();
    const count = await applied();
    expect(count).toBeGreaterThan(50);
    await deploy();
    expect(await applied()).toBe(count);
  }, 120_000);

  it('upgrades a database from before 160 only without a working API, all or nothing, and keeps the data', async () => {
    const { AppDataSource } = await import('../data-source');
    const latest = await applied();
    await AppDataSource.initialize();
    while (await value(`SELECT to_regclass('pick_errors') IS NOT NULL`))
      await AppDataSource.undoLastMigration();
    await AppDataSource.destroy();
    const before = await applied();
    expect(before).toBeLessThan(latest as number);

    // A pilot that was given 30 days before the trial became three months.
    await owner.query(
      `INSERT INTO tenants (name, slug, subscription_status, trial_started_at, trial_ends_at)
       VALUES ('T', 'deploy-check', 'TRIAL', '2026-12-20T09:00:00Z', '2027-01-19T09:00:00Z')`,
    );
    const trial = `SELECT concat(subscription_status, ' ', extract(epoch FROM trial_ends_at - trial_started_at)::int / 86400) FROM tenants`;

    for (const [role, name] of [
      [ROLE, 'any'], // the API
      [undefined, ''], // the API of the version before row-level security
    ] as const) {
      const api = await connect(database, role, name);
      try {
        await expect(deploy()).rejects.toThrow(/docker compose stop proxy api/);
      } finally {
        await api.destroy();
      }
      expect(await applied()).toBe(before);
    }

    // The last statement of 160 fails: nothing of it may stay.
    await owner.query('CREATE TABLE idx_movements_warehouse_completed (id int)');
    await expect(deploy()).rejects.toThrow(/idx_movements_warehouse_completed/);
    expect(await applied()).toBe(before);
    expect(
      await value(
        `SELECT concat(to_regclass('pick_errors'), to_regclass('idx_order_picks_created'))`,
      ),
    ).toBe('');

    await owner.query('DROP TABLE idx_movements_warehouse_completed');
    await deploy();
    expect(await applied()).toBe(latest);
    expect(await value(trial)).toBe('TRIAL 30');
  }, 120_000);
});
