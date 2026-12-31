import { AnalyticsService } from './analytics.service';

describe('dashboard calculations', () => {
  it('simultaneous requests for one warehouse share a calculation, later ones start a new one', async () => {
    const query = jest.fn().mockImplementation(async () => [{}]);
    const service = new AnalyticsService({ query } as never);
    const [first, second] = await Promise.all([
      service.getDashboard('t1', 'w1'),
      service.getDashboard('t1', 'w1'),
    ]);
    expect(second).toBe(first);
    expect(query).toHaveBeenCalledTimes(4);
    await service.getDashboard('t1', 'w1');
    expect(query).toHaveBeenCalledTimes(8);
    await Promise.all([service.getDashboard('t1', 'w1'), service.getDashboard('t2', 'w1')]);
    expect(query).toHaveBeenCalledTimes(16); // another organisation never gets a shared answer
  });

  it('a failure is not kept', async () => {
    const query = jest.fn().mockRejectedValueOnce(new Error('down')).mockResolvedValue([{}]);
    const service = new AnalyticsService({ query } as never);
    await expect(service.getDashboard('t1', 'w1')).rejects.toThrow('down');
    await expect(service.getDashboard('t1', 'w1')).resolves.toMatchObject({ warehouseId: 'w1' });
  });
});
