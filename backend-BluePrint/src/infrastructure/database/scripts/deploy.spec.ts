import { assertConnectionsFit } from './deploy';

describe('assertConnectionsFit', () => {
  // PostgreSQL by default: 100 connections, 3 of them for a superuser.
  it.each([
    ['the defaults', {}],
    ['four processes with the default pool', { APP_WORKERS: '4' }],
    ['eight processes with a pool of 10', { APP_WORKERS: '8', DB_POOL_MAX: '10' }],
  ])('accepts %s', (_name, env) => {
    expect(() => assertConnectionsFit(env, 97)).not.toThrow();
  });

  it('names the pool size that fits, and that size really fits', () => {
    expect(() => assertConnectionsFit({ APP_WORKERS: '8' }, 97)).toThrow(
      /= 173, а доступно 97\. Укажите в \.env DB_POOL_MAX не больше 10$/,
    );
    expect(() => assertConnectionsFit({ APP_WORKERS: '8', DB_POOL_MAX: '11' }, 97)).toThrow();
  });

  it('asks for fewer processes when no pool fits', () => {
    expect(() => assertConnectionsFit({ APP_WORKERS: '64' }, 97)).toThrow(
      /Уменьшите в \.env APP_WORKERS/,
    );
  });

  it('refuses a value that is not a number', () => {
    expect(() => assertConnectionsFit({ DB_POOL_MAX: 'many' }, 97)).toThrow(/DB_POOL_MAX/);
  });
});
