import { validationSchema } from './index';

describe('environment validation', () => {
  const env = {
    APP_ENV: 'production',
    DB_HOST: 'h',
    DB_USER: 'u',
    DB_PASSWORD: 'p',
    DB_NAME: 'n',
    REDIS_HOST: 'r',
    JWT_SECRET: 'a'.repeat(64),
    JWT_REFRESH_SECRET: 'b'.repeat(64),
  };
  const error = (change: Record<string, unknown>) =>
    validationSchema.validate({ ...env, ...change }).error?.message;

  it('production refuses short, example and repeated secrets', () => {
    expect(error({})).toBeUndefined();
    expect(error({ JWT_SECRET: 'short' })).toMatch(/JWT_SECRET/);
    expect(error({ JWT_SECRET: 'your-super-secret-jwt-key-minimum-32-characters-long' })).toMatch(
      /example secret/,
    );
    expect(error({ JWT_REFRESH_SECRET: env.JWT_SECRET })).toMatch(/JWT_REFRESH_SECRET/);
  });

  it('development keeps the example secrets working, and NODE_ENV=production is the default for APP_ENV', () => {
    expect(
      error({
        APP_ENV: 'development',
        JWT_SECRET: 'your-super-secret-jwt-key-minimum-32-characters-long',
      }),
    ).toBeUndefined();
    const saved = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    expect(validationSchema.validate({ ...env, APP_ENV: undefined }).value.APP_ENV).toBe(
      'production',
    );
    process.env.NODE_ENV = saved;
  });
});
