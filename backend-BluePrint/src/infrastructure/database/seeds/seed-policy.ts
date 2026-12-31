export function assertDemoSeedAllowed(env: NodeJS.ProcessEnv = process.env): void {
  if (env.APP_ENV === 'production' || env.NODE_ENV === 'production') {
    throw new Error(
      'Demo seed cannot run when APP_ENV or NODE_ENV is production. Use db:bootstrap for the administrator only.',
    );
  }
}

export function assertTestDatabase(env: NodeJS.ProcessEnv = process.env): void {
  const name = env.DB_NAME ?? '';
  const production = env.APP_ENV === 'production';
  if (production || !name.endsWith('_test')) {
    const reason = production
      ? 'APP_ENV is production'
      : `database "${name || '(unset)'}" does not end with _test`;
    throw new Error(
      `Refusing test fixtures (${reason}). E2E requires APP_ENV=test and DB_NAME ending with _test.`,
    );
  }
}
