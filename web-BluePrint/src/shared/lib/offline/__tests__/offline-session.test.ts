import { MemoryStore } from '../memory-store'
import { authorizedSyncTransport, getOfflineSession, leaveOffline, openOfflineSession } from '../offline-session'
import { runOfflineLogout } from '../offline-logout'
import type { SyncTransport } from '../types'

const scope = { tenantId: 'tenant-1', userId: 'user-1', warehouseId: 'wh-1' }

function quietTransport(): SyncTransport & { pulls: number } {
  const transport = {
    pulls: 0,
    async push() {
      return { serverTime: '', results: [] }
    },
    async pull() {
      transport.pulls += 1
      return { cursor: '2026-06-02T00:00:00.000Z', full: true, tasks: [], catalog: { products: [], cells: [] } }
    },
  }
  return transport
}

describe('authorized sync session', () => {
  afterEach(async () => {
    await leaveOffline('keep')
  })

  it('refuses to call the server without a token and sends the bearer token when signed in', async () => {
    const http = {
      post: jest.fn().mockResolvedValue({ data: { serverTime: '', results: [] } }),
      get: jest.fn().mockResolvedValue({ data: { cursor: 'c', full: true, tasks: [], catalog: { products: [], cells: [] } } }),
    }
    const signedOut = authorizedSyncTransport(http, () => null)
    await expect(signedOut.push('dev', [])).rejects.toThrow('Not signed in')
    expect(http.post).not.toHaveBeenCalled()

    const signedIn = authorizedSyncTransport(http, () => 'tok')
    await signedIn.push('dev', [])
    expect(http.post).toHaveBeenCalledWith(
      '/sync/push',
      { deviceId: 'dev', operations: [] },
      { headers: { Authorization: 'Bearer tok' } },
    )
  })

  it('syncs on start and again when the network subscription fires', async () => {
    const transport = quietTransport()
    let listener: (() => void) | null = null
    openOfflineSession(scope, () => 'tok', {
      store: new MemoryStore(),
      transport,
      deviceId: 'd',
      subscribeOnline(cb) {
        listener = cb
        return () => {
          listener = null
        }
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const afterStart = transport.pulls
    expect(afterStart).toBeGreaterThan(0)
    listener?.()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(transport.pulls).toBeGreaterThan(afterStart)
    getOfflineSession()?.stop()
    expect(listener).toBeNull()
  })

  it('logout keeps the unsent queue and the next user does not read it', async () => {
    const mine = new MemoryStore()
    const session = openOfflineSession(scope, () => 'tok', {
      store: mine,
      transport: quietTransport(),
      deviceId: 'd',
      subscribeOnline: () => () => undefined,
    })
    await session.terminal.moveInventory({
      inventoryItemId: 'i',
      warehouseId: 'wh-1',
      toCellId: 'c',
      type: 'TRANSFER',
      quantity: 1,
    })
    runOfflineLogout()
    expect(getOfflineSession()).toBeNull()
    const kept = await mine.transaction(['outbox'], (tx) => tx.getAll('outbox'))
    expect(kept).toHaveLength(1)

    const other = new MemoryStore()
    openOfflineSession({ ...scope, userId: 'user-2' }, () => 'tok', {
      store: other,
      transport: quietTransport(),
      deviceId: 'd',
      subscribeOnline: () => () => undefined,
    })
    expect(await other.transaction(['outbox'], (tx) => tx.getAll('outbox'))).toEqual([])
    expect(await mine.transaction(['outbox'], (tx) => tx.getAll('outbox'))).toHaveLength(1)
  })
})
