/**
 * Safety policy for data-changing maintenance (reservation reconciliation apply).
 * Pure: no connection is opened here. It reuses the local-environment rules in scripts/dev/local-env.cjs
 * (loopback host, fixed project port, role, database name, environment class) and adds apply-only checks.
 * ALLOW_REMOTE_DATABASE is deliberately not consulted: a remote host is refused for apply.
 */
// eslint-disable-next-line @typescript-eslint/no-var-requires
const localEnv = require('../../../scripts/dev/local-env.cjs') as {
  checkLocalEnv(env: Record<string, string>, name: string): string[];
  marker(name: string): string;
  ENVIRONMENTS: Record<string, { db: string }>;
};

export const PLAN_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PlanTarget {
  host: string;
  port: number;
  database: string;
}

export interface SavedPlan {
  mode?: string;
  tenantId?: string;
  generatedAt?: string;
  target?: PlanTarget;
  items?: unknown[];
}

export interface ApplyRequest {
  envName: string;
  env: Record<string, string>;
  tenant?: string;
  confirm?: string;
  plan?: SavedPlan;
  now: Date;
}

/** Target-only checks. Used before any dry-run or apply connection. Empty list means the target may be used. */
export function validateTarget(envName: string, env: Record<string, string>): string[] {
  return localEnv.checkLocalEnv(env, envName);
}

/** Everything that must hold before an apply connection is opened. Empty list means apply may start. */
export function validateApplyRequest(req: ApplyRequest): string[] {
  const problems = validateTarget(req.envName, req.env);
  const { tenant, confirm, plan } = req;
  if (!tenant || !UUID.test(tenant)) problems.push('a valid --tenant <uuid> is required');
  if (!confirm) problems.push('explicit apply confirmation is missing (--confirm <tenant uuid>)');
  else if (confirm !== tenant) problems.push('apply confirmation does not match the tenant');
  if (!plan) {
    problems.push('a saved dry-run plan is required (--plan <file>)');
    return problems;
  }
  if (plan.mode !== 'DRY_RUN') problems.push('plan is not a dry-run plan');
  if (plan.tenantId !== tenant) problems.push('plan belongs to another tenant');
  const expected: PlanTarget = {
    host: req.env.DB_HOST,
    port: Number(req.env.DB_PORT),
    database: req.env.DB_NAME,
  };
  const t = plan.target;
  if (
    !t ||
    t.host !== expected.host ||
    t.port !== expected.port ||
    t.database !== expected.database
  ) {
    problems.push('plan was produced for a different database');
  }
  const generated = plan.generatedAt ? Date.parse(plan.generatedAt) : NaN;
  if (!Number.isFinite(generated)) problems.push('plan has no valid generation time');
  else if (req.now.getTime() - generated > PLAN_MAX_AGE_MS || generated > req.now.getTime()) {
    problems.push('plan is stale; run a new dry run');
  }
  if (!Array.isArray(plan.items)) problems.push('plan has no item list');
  return problems;
}

/** Live-database identity: the project-owned marker comment must be present on the connected database. */
export function databaseIdentityProblems(
  envName: string,
  env: Record<string, string>,
  live: { database: string; comment: string | null; port: number },
): string[] {
  const problems: string[] = [];
  if (live.database !== env.DB_NAME)
    problems.push(`connected database "${live.database}" is not ${env.DB_NAME}`);
  if (live.port !== Number(env.DB_PORT)) problems.push('connected port is not the project port');
  if (live.comment !== localEnv.marker(envName))
    problems.push('database does not carry the project ownership marker');
  return problems;
}
