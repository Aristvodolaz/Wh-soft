import { SyncService } from '../sync.service';
import { JwtPayload } from '../../../../../shared/decorators/current-user.decorator';

const user = { sub: 'u1', email: 'w@x', tenantId: 't1', role: 'WORKER' } as JwtPayload;
class Second1710000000020 {}
class First1710000000010 {}
const WAREHOUSE = '00000000-0000-4000-8000-0000000000aa';

function service(taskRows: Array<{ id: string; updatedAt: string }>) {
  const seen: { sql: string; params: unknown[] } = { sql: '', params: [] };
  const dataSource = {
    migrations: [new Second1710000000020(), new First1710000000010()],
    query: jest.fn(async (sql: string, params: unknown[] = []) => {
      if (sql.includes('NOW()')) return [{ now: '2026-06-01T00:00:00.000Z' }];
      if (sql.includes('FROM tasks')) {
        seen.sql = sql;
        seen.params = params;
        return taskRows;
      }
      if (sql.includes('FROM products')) return [];
      if (sql.includes('FROM cells')) return [{ id: 'cell-1' }];
      return [];
    }),
  };
  return { svc: new SyncService(dataSource as never, {} as never, {} as never), seen };
}

describe('SyncService.pull pages', () => {
  const rows = [
    { id: 'a', updatedAt: '2026-05-01T00:00:00.000Z' },
    { id: 'b', updatedAt: '2026-05-02T00:00:00.000Z' },
    { id: 'c', updatedAt: '2026-05-03T00:00:00.000Z' },
  ];

  it('returns one page and a cursor for the next page of a snapshot', async () => {
    const { svc, seen } = service(rows);
    const page = await svc.pull(user, { warehouseId: WAREHOUSE, limit: 2 });
    expect(page.tasks).toHaveLength(2);
    expect(page.nextCursor).toBe('2026-05-02T00:00:00.000Z|b');
    expect(page.full).toBe(true);
    expect(page.cursor).toBe('2026-06-01T00:00:00.000Z');
    expect(seen.sql).toContain('LIMIT');
    expect(seen.params[3]).toBe(true);
    expect(seen.params[7]).toBe(3);
    expect((page.catalog as { cells: unknown[] }).cells).toHaveLength(1);
  });

  it('names the release by its newest migration', async () => {
    expect((await service(rows).svc.pull(user, {})).release).toBe('Second1710000000020');
  });

  it('marks a delta as not full and a later snapshot page as a continuation', async () => {
    const { svc, seen } = service(rows);
    const delta = await svc.pull(user, {
      since: '2026-05-01T00:00:00.000Z',
      warehouseId: WAREHOUSE,
      limit: 2,
    });
    expect(delta.full).toBe(false);
    expect(seen.params[3]).toBe(false);

    const next = await svc.pull(user, {
      snapshot: 'true',
      afterUpdatedAt: '2026-05-02T00:00:00.000Z',
      afterId: '00000000-0000-4000-8000-0000000000bb',
      until: '2026-06-01T00:00:00.000Z',
      warehouseId: WAREHOUSE,
      limit: 2,
    });
    expect(next.full).toBe(false);
    expect(seen.params[3]).toBe(true);
    expect((next.catalog as { cells: unknown[] }).cells).toEqual([]);
  });
});
