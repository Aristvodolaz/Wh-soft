import { apiClient } from '@/shared/api/client'
import { IndexedDbStore, deleteOfflineDatabase } from './indexeddb-store'
import { MemoryStore } from './memory-store'
import { registerOfflineLogout } from './offline-logout'
import { SyncEngine } from './sync-engine'
import { OfflineTerminal } from './terminal'
import type { OfflineStore, PullParams, PullResponse, PushResponse, SyncTransport } from './types'

export interface OfflineScope {
  tenantId: string
  userId: string
  warehouseId: string
}

/** One database per tenant, user, and warehouse. The cursor is a row inside that database. */
export function offlineDbName(scope: OfflineScope): string {
  return `wms-terminal:${scope.tenantId}:${scope.userId}:${scope.warehouseId}`
}

interface HttpLike {
  post(url: string, body: unknown, config: { headers: Record<string, string> }): Promise<{ data: PushResponse }>
  get(url: string, config: { headers: Record<string, string>; params: Record<string, unknown> }): Promise<{ data: PullResponse }>
}

/** Sends the current access token. A missing token fails before the request. */
export function authorizedSyncTransport(http: HttpLike, token: () => string | null): SyncTransport {
  const headers = () => {
    const value = token()
    if (!value) throw new Error('Not signed in')
    return { Authorization: `Bearer ${value}` }
  }
  return {
    async push(deviceId, operations) {
      const res = await http.post('/sync/push', { deviceId, operations }, { headers: headers() })
      return res.data
    },
    async pull(params: PullParams) {
      const res = await http.get('/sync/pull', {
        headers: headers(),
        params: { ...params, snapshot: params.snapshot ? 'true' : undefined },
      })
      return res.data
    },
  }
}

type OnlineSub = (cb: () => void) => () => void

/**
 * Tabs share one database, so they share one sequence. A lock keeps two tabs from flushing at once.
 * Two devices do not share that sequence. Each device sends its own order, and a later op waits
 * while an earlier op from the same device is delayed.
 */
export async function withTabLock<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined
  if (!locks) return fn()
  return locks.request(`wms-sync:${name}`, fn)
}

export class OfflineSession {
  private unlisten: (() => void) | null = null

  constructor(
    readonly dbName: string,
    readonly warehouseId: string,
    readonly store: OfflineStore,
    readonly engine: SyncEngine,
    readonly terminal: OfflineTerminal,
    private readonly subscribeOnline: OnlineSub,
    private readonly lock: <T>(fn: () => Promise<T>) => Promise<T>,
  ) {}

  /** Start syncing and resume when the browser reports the network is back. */
  start(): void {
    this.stop()
    this.unlisten = this.subscribeOnline(() => {
      void this.sync()
    })
    void this.sync()
  }

  stop(): void {
    this.unlisten?.()
    this.unlisten = null
  }

  sync() {
    return this.lock(() => this.engine.sync(this.warehouseId))
  }
}

const memoryByName = new Map<string, MemoryStore>()
let current: OfflineSession | null = null

function browserOnline(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => undefined
  const fn = () => cb()
  window.addEventListener('online', fn)
  return () => window.removeEventListener('online', fn)
}

function deviceId(): string {
  if (typeof localStorage === 'undefined') return 'web'
  const key = 'wms-device-id'
  const existing = localStorage.getItem(key)
  if (existing) return existing
  const id = crypto.randomUUID()
  localStorage.setItem(key, id)
  return id
}

function openStore(name: string): OfflineStore {
  if (typeof indexedDB === 'undefined') {
    let store = memoryByName.get(name)
    if (!store) {
      store = new MemoryStore()
      memoryByName.set(name, store)
    }
    return store
  }
  return new IndexedDbStore(name)
}

export interface OpenOfflineOptions {
  store?: OfflineStore
  transport?: SyncTransport
  subscribeOnline?: OnlineSub
  deviceId?: string
}

export function openOfflineSession(
  scope: OfflineScope,
  token: () => string | null,
  options: OpenOfflineOptions = {},
): OfflineSession {
  current?.stop()
  const dbName = offlineDbName(scope)
  const store = options.store ?? openStore(dbName)
  const transport = options.transport ?? authorizedSyncTransport(apiClient as unknown as HttpLike, token)
  const engine = new SyncEngine({ store, transport, deviceId: options.deviceId ?? deviceId() })
  const terminal = new OfflineTerminal({ store })
  const session = new OfflineSession(
    dbName,
    scope.warehouseId,
    store,
    engine,
    terminal,
    options.subscribeOnline ?? browserOnline,
    (fn) => withTabLock(dbName, fn),
  )
  current = session
  registerOfflineLogout(() => {
    void leaveOffline('keep')
  })
  session.start()
  return session
}

export function getOfflineSession(): OfflineSession | null {
  return current
}

/**
 * Logout stops sync. `keep` leaves the unsent queue in this user/warehouse database.
 * `discard` deletes only that database. Another user never opens it.
 */
export async function leaveOffline(action: 'keep' | 'discard'): Promise<void> {
  const session = current
  current = null
  session?.stop()
  if (action === 'discard' && session && typeof indexedDB !== 'undefined') {
    await deleteOfflineDatabase(session.dbName)
  }
}

export function stopOfflineSession(): void {
  current?.stop()
  current = null
}
