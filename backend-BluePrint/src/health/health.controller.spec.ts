import { HealthController } from './health.controller';

describe('HealthController', () => {
  const health = { check: jest.fn() };
  const db = { pingCheck: jest.fn().mockResolvedValue({ database: { status: 'up' } }) };
  const memory = { checkHeap: jest.fn() };
  const redis = { isHealthy: jest.fn().mockResolvedValue({ redis: { status: 'up' } }) };
  const controller = new HealthController(
    health as never,
    db as never,
    memory as never,
    redis as never,
  );

  it('liveness does not ask the database or redis', () => {
    expect(controller.live()).toEqual({ status: 'ok' });
    expect(db.pingCheck).not.toHaveBeenCalled();
    expect(redis.isHealthy).not.toHaveBeenCalled();
  });

  it('readiness checks database and redis and not the heap', async () => {
    health.check.mockImplementation(async (checks: Array<() => Promise<unknown>>) => {
      for (const check of checks) await check();
      return { status: 'ok' };
    });
    await controller.ready();
    expect(db.pingCheck).toHaveBeenCalledWith('database');
    expect(redis.isHealthy).toHaveBeenCalledWith('redis');
    expect(memory.checkHeap).not.toHaveBeenCalled();
  });
});
