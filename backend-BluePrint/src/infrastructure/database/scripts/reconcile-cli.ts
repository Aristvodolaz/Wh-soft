import {
  applyPlannedRelease,
  Plan,
  planReconciliation,
} from '../../../modules/orders/application/services/reservation-reconciliation';
import { Sql } from '../../../modules/inventory/application/services/stock-move';
import {
  databaseIdentityProblems,
  validateApplyRequest,
  validateTarget,
  SavedPlan,
} from '../maintenance-guard';

/**
 * Reservation reconciliation command logic. Every check runs before `openDatabase` is called,
 * except the live ownership-marker check, which runs on the connected database before any write.
 */

export interface LiveIdentity {
  database: string;
  port: number;
  comment: string | null;
}
export interface OpenedDatabase {
  sql: Sql;
  identity(): Promise<LiveIdentity>;
  transaction<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
export interface ReconcileDeps {
  loadFileEnv(envName: string): { envFile: string; env: Record<string, string> };
  readPlan(path: string): SavedPlan;
  openDatabase(envFile: string): Promise<OpenedDatabase>;
  writeFile(path: string, text: string): void;
  now(): Date;
  out(text: string): void;
}

export interface Args {
  envName: string;
  tenant?: string;
  apply: boolean;
  planPath?: string;
  confirm?: string;
}

export function parseArgs(argv: string[]): Args {
  const value = (name: string): string | undefined => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const envName = value('env') ?? 'test';
  return {
    envName,
    tenant: value('tenant'),
    apply: argv.includes('--apply'),
    planPath: value('plan'),
    confirm: value('confirm'),
  };
}

export async function runReconcile(argv: string[], deps: ReconcileDeps): Promise<void> {
  const args = parseArgs(argv);
  const { envFile, env } = deps.loadFileEnv(args.envName);

  if (!args.apply) {
    const problems = validateTarget(args.envName, env);
    if (problems.length) throw new Error(`target refused: ${problems.join('; ')}`);
    if (!args.tenant) throw new Error('--tenant <uuid> is required');
    const db = await deps.openDatabase(envFile);
    try {
      const live = await db.identity();
      const liveProblems = databaseIdentityProblems(args.envName, env, live);
      if (liveProblems.length) throw new Error(`target refused: ${liveProblems.join('; ')}`);
      const plan = await planReconciliation(db.sql, args.tenant);
      const report = {
        mode: 'DRY_RUN',
        changedRecords: 0,
        generatedAt: deps.now().toISOString(),
        target: { host: env.DB_HOST, port: Number(env.DB_PORT), database: env.DB_NAME },
        ...plan,
      };
      deps.out(JSON.stringify(report, null, 2));
    } finally {
      await db.close();
    }
    return;
  }

  let plan: SavedPlan | undefined;
  if (args.planPath) {
    try {
      plan = deps.readPlan(args.planPath);
    } catch {
      plan = undefined;
    }
  }
  const problems = validateApplyRequest({
    envName: args.envName,
    env,
    tenant: args.tenant,
    confirm: args.confirm,
    plan,
    now: deps.now(),
  });
  if (problems.length) throw new Error(`apply refused: ${problems.join('; ')}`);

  const tenant = args.tenant as string;
  const db = await deps.openDatabase(envFile);
  const results: unknown[] = [];
  try {
    const live = await db.identity();
    const liveProblems = databaseIdentityProblems(args.envName, env, live);
    if (liveProblems.length) throw new Error(`apply refused: ${liveProblems.join('; ')}`);
    for (const item of (plan as Plan).items) {
      results.push(await db.transaction((sql) => applyPlannedRelease(sql, tenant, item as never)));
    }
  } finally {
    await db.close();
  }
  const auditFile = `${args.planPath}.audit.json`;
  const audit = {
    mode: 'APPLY',
    tenantId: tenant,
    appliedAt: deps.now().toISOString(),
    planFile: args.planPath,
    results,
  };
  deps.writeFile(auditFile, JSON.stringify(audit, null, 2));
  deps.out(
    JSON.stringify(
      {
        released: results.filter((r) => (r as { outcome: string }).outcome === 'RELEASED').length,
        auditFile,
      },
      null,
      2,
    ),
  );
}
