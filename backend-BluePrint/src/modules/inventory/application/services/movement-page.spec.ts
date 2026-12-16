import {
  assertDtoShape,
  includesTerm,
  isAfterMovementCursor,
  pageMovements,
  sliceList,
} from './movement-page';

describe('movement page cursor', () => {
  const createdAt = '2026-06-01T12:00:00.000Z';

  it('does not repeat a row when the next page shares the same timestamp', () => {
    const rows = [
      { id: '00000000-0000-4000-8000-0000000000a1', createdAt },
      { id: '00000000-0000-4000-8000-0000000000b2', createdAt },
    ];

    const first = pageMovements(rows, 1);
    expect(first.items.map((row) => row.id)).toEqual(['00000000-0000-4000-8000-0000000000b2']);
    expect(first.nextCursor).toBeTruthy();

    const rest = rows.filter((row) => isAfterMovementCursor(row, first.nextCursor!));
    const second = pageMovements(rest, 1);
    expect(second.items.map((row) => row.id)).toEqual(['00000000-0000-4000-8000-0000000000a1']);
    expect(second.nextCursor).toBeNull();

    const seen = [...first.items, ...second.items].map((row) => row.id);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('does not repeat a searched row that shares createdAt on the next page', () => {
    const rows = [
      { id: 'a', createdAt, sku: 'SKU-1', name: 'Widget' },
      { id: 'b', createdAt, sku: 'SKU-2', name: 'Widget' },
      { id: 'c', createdAt, sku: 'OTHER', name: 'Bolt' },
    ];
    const first = sliceList(rows, { limit: 1, search: 'widget' }, (row) =>
      includesTerm('widget', [row.sku, row.name]),
    );
    expect(first.items.map((row) => row.id)).toEqual(['b']);
    const second = sliceList(
      rows,
      { limit: 1, search: 'widget', cursor: first.nextCursor! },
      (row) => includesTerm('widget', [row.sku, row.name]),
    );
    expect(second.items.map((row) => row.id)).toEqual(['a']);
    expect(second.nextCursor).toBeNull();
    const seen = [...first.items, ...second.items].map((row) => row.id);
    expect(new Set(seen).size).toBe(seen.length);
  });
});

describe('list DTO contract', () => {
  it('rejects a page that omits nextCursor', () => {
    expect(() => assertDtoShape({ items: [] }, ['items', 'nextCursor'], 'page')).toThrow(
      /nextCursor/,
    );
  });

  it('rejects a product that omits sku', () => {
    expect(() =>
      assertDtoShape({ id: '1', name: 'Widget' }, ['id', 'sku', 'name'], 'product'),
    ).toThrow(/sku/);
  });

  it('accepts a page whose item has the required sku', () => {
    const page = sliceList([{ id: 'b', createdAt: '2026-06-01T12:00:00.000Z', sku: 'SKU-1' }], {
      limit: 10,
    });
    assertDtoShape(page, ['items', 'nextCursor'], 'page');
    assertDtoShape(page.items[0], ['id', 'sku', 'createdAt'], 'product');
    expect(page.items[0].sku).toBe('SKU-1');
  });
});
