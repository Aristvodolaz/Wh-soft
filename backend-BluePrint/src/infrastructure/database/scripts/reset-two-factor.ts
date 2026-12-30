/**
 * Removes the second factor of one administrator who lost both the phone and the recovery codes, or whose
 * secret no longer opens because TWO_FACTOR_KEY changed. Operator tool for the server console: no HTTP route.
 * Check who is asking first: after this the password alone opens the account.
 *
 *   TWO_FACTOR_RESET_ORG=<organisation slug> TWO_FACTOR_RESET_EMAIL=<email> \
 *     node dist/infrastructure/database/scripts/reset-two-factor.js --production
 *
 * It closes every session of that user and writes TWO_FACTOR_RESET_BY_OPERATOR to admin_actions.
 * Production is refused without --production. Exit codes: 0 removed, 2 no such user or factor, 1 error.
 */
import '../../../load-env';
import type { EntityManager } from 'typeorm';
import { rowsOf } from '../../../shared/database/rows-of';

/** Call it inside a transaction. False: no such user, or the user has no second factor. */
export async function resetTwoFactor(
  m: Pick<EntityManager, 'query'>,
  slug: string,
  email: string,
): Promise<boolean> {
  const [removed] = rowsOf(
    await m.query(
      `DELETE FROM user_two_factor f USING users u, tenants t
        WHERE u.id = f.user_id AND t.id = u.tenant_id AND t.slug = $1 AND lower(u.email) = lower($2)
        RETURNING f.user_id, f.tenant_id`,
      [slug, email],
    ),
  ) as { user_id: string; tenant_id: string }[];
  if (!removed) return false;
  await m.query(
    `UPDATE user_sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`,
    [removed.user_id],
  );
  // The operator has no account here, so the row names the user twice and the action names the operator.
  await m.query(
    `INSERT INTO admin_actions (tenant_id, actor_id, action, target_id, detail)
     VALUES ($1, $2, 'TWO_FACTOR_RESET_BY_OPERATOR', $2, '{"source":"server console"}'::jsonb)`,
    [removed.tenant_id, removed.user_id],
  );
  return true;
}

async function main(): Promise<void> {
  const { TWO_FACTOR_RESET_ORG: slug, TWO_FACTOR_RESET_EMAIL: email } = process.env;
  const production = process.env.APP_ENV === 'production' || process.env.NODE_ENV === 'production';
  if (production && !process.argv.includes('--production'))
    throw new Error('refused in a production environment; add --production to confirm');
  if (!slug || !email)
    throw new Error('TWO_FACTOR_RESET_ORG and TWO_FACTOR_RESET_EMAIL are required');

  // Imported after the environment is loaded.
  const { AppDataSource } = await import('../data-source');
  await AppDataSource.initialize();
  try {
    const removed = await AppDataSource.transaction((m) => resetTwoFactor(m, slug, email));
    if (removed) console.log('Second factor removed, all sessions of the user are closed.');
    else {
      console.error('Nothing changed: no such user, or the user has no second factor.');
      process.exitCode = 2;
    }
  } finally {
    await AppDataSource.destroy();
  }
}

if (require.main === module) {
  main().catch((error: Error) => {
    console.error('[reset-two-factor] failed:', error.message);
    process.exit(1);
  });
}
