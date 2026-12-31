import { HealthController } from './health.controller';

describe('HealthController', () => {
  const health = { check: jest.fn() };
  const db = { pingCheck: jest.fn().mockResolvedValue({ database: { status: 'up' } }) };
  const redis = { isHealthy: jest.fn().mockResolvedValue({ redis: { status: 'up' } }) };
  const controller = new HealthController(health as never, db as never, redis as never);

  it('liveness does not ask the database or redis', () => {
    expect(controller.live()).toEqual({ status: 'ok' });
    expect(db.pingCheck).not.toHaveBeenCalled();
    expect(redis.isHealthy).not.toHaveBeenCalled();
  });

  it.each(['ready', 'check'] as const)('%s asks the database and redis', async (name) => {
    jest.clearAllMocks();
    health.check.mockImplementation(async (checks: Array<() => Promise<unknown>>) => {
      for (const check of checks) await check();
      return { status: 'ok' };
    });
    await controller[name]();
    expect(db.pingCheck).toHaveBeenCalledWith('database');
    expect(redis.isHealthy).toHaveBeenCalledWith('redis');
  });
});
