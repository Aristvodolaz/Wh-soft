import { runReconcile, ReconcileDeps, OpenedDatabase } from './reconcile-cli';

const TENANT = '11111111-2222-4333-8444-555555555555';
const NOW = new Date('2026-12-16T12:00:00Z');
const LOCAL = {
  APP_ENV: 'test',
  DB_HOST: '127.0.0.1',
  DB_PORT: '15432',
  DB_USER: 'inventum_app',
  DB_NAME: 'inventum_test',
  REDIS_HOST: '127.0.0.1',
  REDIS_PORT: '6399',
};

function fakeDeps(fileEnv: Record<string, string>, plan?: unknown) {
  const db: OpenedDatabase = {
    sql: { query: jest.fn().mockResolvedValue([]) },
    identity: jest.fn().mockResolvedValue({
      database: 'inventum_test',
      port: 15432,
      comment: 'inventum-local:test',
    }),
    transaction: jest.fn(async (work) => work({ query: jest.fn().mockResolvedValue([]) })),
    close: jest.fn().mockResolvedValue(undefined),
  };
  const deps = {
    loadFileEnv: jest.fn(() => ({ envFile: '.env.test.local', env: fileEnv })),
    readPlan: jest.fn(() => {
      if (plan === undefined) throw new Error('ENOENT');
      return plan as never;
    }),
    openDatabase: jest.fn(async () => db),
    writeFile: jest.fn(),
    now: () => NOW,
    out: jest.fn(),
  } as unknown as ReconcileDeps & {
    openDatabase: jest.Mock;
    writeFile: jest.Mock;
    readPlan: jest.Mock;
  };
  return { deps, db };
}

const goodPlan = {
  mode: 'DRY_RUN',
  tenantId: TENANT,
  generatedAt: new Date(NOW.getTime() - 3600_000).toISOString(),
  target: { host: '127.0.0.1', port: 15432, database: 'inventum_test' },
  items: [],
};
const apply = (extra: string[] = []) => [
  '--tenant',
  TENANT,
  '--apply',
  '--plan',
  'plan.json',
  '--confirm',
  TENANT,
  ...extra,
];

describe('reconcile command: the database is never opened when a check rejects the target', () => {
  const refusals: Array<[string, string[], Record<string, string>, unknown?]> = [
    ['unknown local database', apply(), { ...LOCAL, DB_NAME: 'inventum_other' }, goodPlan],
    ['incorrect local port', apply(), { ...LOCAL, DB_PORT: '5432' }, goodPlan],
    ['incorrect database name', apply(), { ...LOCAL, DB_NAME: 'wms_db' }, goodPlan],
    ['remote host', apply(), { ...LOCAL, DB_HOST: '192.0.2.10' }, goodPlan],
    [
      'remote host with ALLOW_REMOTE_DATABASE=true',
      apply(),
      { ...LOCAL, DB_HOST: '198.51.100.10', ALLOW_REMOTE_DATABASE: 'true' },
      goodPlan,
    ],
    [
      'missing confirmation',
      ['--tenant', TENANT, '--apply', '--plan', 'plan.json'],
      LOCAL,
      goodPlan,
    ],
    [
      'invalid tenant confirmation',
      [
        '--tenant',
        TENANT,
        '--apply',
        '--plan',
        'plan.json',
        '--confirm',
        '99999999-9999-4999-8999-999999999999',
      ],
      LOCAL,
      goodPlan,
    ],
    ['missing plan', apply(), LOCAL, undefined],
    [
      'stale plan',
      apply(),
      LOCAL,
      { ...goodPlan, generatedAt: new Date(NOW.getTime() - 72 * 3600_000).toISOString() },
    ],
  ];

  it.each(refusals)('%s', async (_name, argv, env, plan) => {
    const { deps } = fakeDeps(env, plan);
    await expect(runReconcile(argv, deps)).rejects.toThrow(/refused/);
    expect(deps.openDatabase).not.toHaveBeenCalled();
    expect(deps.writeFile).not.toHaveBeenCalled();
  });

  it('dry run against a remote host is refused before any connection', async () => {
    const { deps } = fakeDeps({ ...LOCAL, DB_HOST: '203.0.113.10' });
    await expect(runReconcile(['--tenant', TENANT], deps)).rejects.toThrow(/refused/);
    expect(deps.openDatabase).not.toHaveBeenCalled();
  });

  it('a live database without the ownership marker is refused before any change', async () => {
    const { deps, db } = fakeDeps(LOCAL, goodPlan);
    (db.identity as jest.Mock).mockResolvedValueOnce({
      database: 'inventum_test',
      port: 15432,
      comment: null,
    });
    await expect(runReconcile(apply(), deps)).rejects.toThrow(/ownership marker/);
    expect(db.transaction).not.toHaveBeenCalled();
    expect(deps.writeFile).not.toHaveBeenCalled();
  });

  it('the approved local plan is applied and an audit artifact is written', async () => {
    const { deps, db } = fakeDeps(LOCAL, goodPlan);
    await runReconcile(apply(), deps);
    expect(deps.openDatabase).toHaveBeenCalledTimes(1);
    expect(db.close).toHaveBeenCalled();
    expect(deps.writeFile).toHaveBeenCalledWith(
      'plan.json.audit.json',
      expect.stringContaining('"mode": "APPLY"'),
    );
  });

  it('dry run on the approved local database is read-only and reports a target', async () => {
    const { deps } = fakeDeps(LOCAL);
    await runReconcile(['--tenant', TENANT], deps);
    const report = JSON.parse((deps.out as jest.Mock).mock.calls[0][0]);
    expect(report).toMatchObject({
      mode: 'DRY_RUN',
      changedRecords: 0,
      target: { port: 15432, database: 'inventum_test' },
    });
    expect(deps.writeFile).not.toHaveBeenCalled();
  });
});
