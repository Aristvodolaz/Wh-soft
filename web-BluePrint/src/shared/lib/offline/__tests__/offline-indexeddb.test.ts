import 'fake-indexeddb/auto'
globalThis.structuredClone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

import { IndexedDbStore, deleteOfflineDatabase } from '../indexeddb-store'
import { offlineDbName } from '../offline-session'
import { SyncEngine } from '../sync-engine'
import { OfflineTerminal } from '../terminal'
import type { CatalogCell, LocalTask, OutboxEntry, SyncTransport } from '../types'

const scope = (userId: string, warehouseId: string) => ({ tenantId: 'tenant-1', userId, warehouseId })

const task = (id: string): LocalTask => ({
  id,
  warehouseId: 'w',
  type: 'PICK',
  status: 'ASSIGNED',
  priority: 'NORMAL',
  title: id,
  assignedTo: 'u',
  fromCellId: null,
  toCellId: null,
  productId: null,
  quantity: 1,
  notes: null,
  dueAt: null,
  updatedAt: '2026-06-01T00:00:00.000Z',
})

describe('IndexedDB offline scope', () => {
  const names: string[] = []

  afterEach(async () => {
    await Promise.all(names.splice(0).map((name) => deleteOfflineDatabase(name)))
  })

  it('keeps an offline start and complete across a closed database and then sends them in order', async () => {
    const name = offlineDbName(scope('user-1', 'wh-1'))
    names.push(name)
    const first = new IndexedDbStore(name)
    let n = 0
    const terminal = new OfflineTerminal({ store: first, newId: () => `op-${++n}` })
    await first.transaction(['tasks'], (tx) => tx.put('tasks', 't1', task('t1')))
    await terminal.startTask('t1')
    await terminal.completeTask('t1')
    await first.close()

    let online = false
    const applied: string[] = []
    let clock = 0
    const transport: SyncTransport = {
      async push(_device, ops) {
        if (!online) throw new Error('offline')
        applied.push(...ops.map((op) => op.type))
        return { serverTime: '', results: ops.map((op) => ({ opId: op.opId, outcome: 'APPLIED' as const })) }
      },
      async pull() {
        return { cursor: '2026-06-02T00:00:00.000Z', full: true, tasks: [], catalog: { products: [], cells: [] } }
      },
    }
    const second = new IndexedDbStore(name)
    const blocked = new SyncEngine({ store: second, transport, deviceId: 'd', now: () => clock })
    expect((await blocked.flush()).offline).toBe(true)
    expect(applied).toEqual([])
    await second.close()

    const third = new IndexedDbStore(name)
    const queued = await third.transaction(['outbox'], (tx) => tx.getAll<OutboxEntry>('outbox'))
    expect(queued.sort((a, b) => a.seq - b.seq).map((row) => row.type)).toEqual(['TASK_START', 'TASK_COMPLETE'])
    online = true
    clock = 60_000
    const resumed = new SyncEngine({ store: third, transport, deviceId: 'd', now: () => clock })
    expect((await resumed.flush()).applied).toBe(2)
    expect(applied).toEqual(['TASK_START', 'TASK_COMPLETE'])
    await third.close()
  })

  it('does not show one user the other user cache', async () => {
    const aName = offlineDbName(scope('user-a', 'wh-1'))
    const bName = offlineDbName(scope('user-b', 'wh-1'))
    names.push(aName, bName)
    const a = new IndexedDbStore(aName)
    await a.transaction(['tasks'], (tx) => tx.put('tasks', 'secret', { ...task('secret'), title: 'secret' }))
    await a.close()
    const b = new IndexedDbStore(bName)
    expect(await b.transaction(['tasks'], (tx) => tx.getAll('tasks'))).toEqual([])
    const again = new IndexedDbStore(aName)
    const rows = await again.transaction(['tasks'], (tx) => tx.getAll<LocalTask>('tasks'))
    expect(rows.map((row) => row.title)).toEqual(['secret'])
    await again.close()
    await deleteOfflineDatabase(aName)
    const wiped = new IndexedDbStore(aName)
    expect(await wiped.transaction(['tasks'], (tx) => tx.getAll('tasks'))).toEqual([])
    expect(await b.transaction(['tasks'], (tx) => tx.getAll('tasks'))).toEqual([])
    await b.close()
    await again.close()
    await wiped.close()
  })

  it('loads the catalog of the warehouse that was just selected', async () => {
    const w1 = offlineDbName(scope('user-1', 'wh-1'))
    const w2 = offlineDbName(scope('user-1', 'wh-2'))
    names.push(w1, w2)
    const store1 = new IndexedDbStore(w1)
    const store2 = new IndexedDbStore(w2)
    const engine = new SyncEngine({
      store: store2,
      deviceId: 'd',
      now: () => 0,
      transport: {
        async push() {
          return { serverTime: '', results: [] }
        },
        async pull(params) {
          return {
            cursor: '2026-06-02T00:00:00.000Z',
            full: true,
            tasks: [],
            catalog: {
              products: [{ id: 'p', sku: 'SKU', name: 'Bolt', barcode: '111', isActive: true }],
              cells: [{ id: 'c', code: params.warehouseId ?? '', barcode: 'CELL', isActive: true }],
            },
          }
        },
      },
    })
    await engine.pull('wh-2')
    const cells = await store2.transaction(['cells'], (tx) => tx.getAll<CatalogCell>('cells'))
    expect(cells.map((cell) => cell.code)).toEqual(['wh-2'])
    expect(await store1.transaction(['cells'], (tx) => tx.getAll('cells'))).toEqual([])
    await store1.close()
    await store2.close()
  })
})
