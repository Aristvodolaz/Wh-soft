'use client'

import { useEffect, useRef, useCallback, useState } from 'react'
import { io } from 'socket.io-client'
import { refreshAccessToken } from '@/shared/api/interceptors'
import { announceOnce } from '@/shared/lib/announce-once'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { RealtimeSession, type WireEvent } from './realtime-session'

// ── Event types emitted by the WMS backend over WebSocket ──────────────────

export type WmsEventType =
  | 'task.assigned'
  | 'task.started'
  | 'task.completed'
  | 'task.failed'
  | 'task.cancelled'
  | 'order.status_changed'
  | 'order.created'
  | 'order.shipped'
  | 'order.item_added'
  | 'inventory.moved'
  | 'inventory.received'
  | 'inventory.changed'
  | 'tasks.changed'
  | 'orders.changed'
  | 'warehouse.utilization_updated'
  | 'ping'

export interface WmsEvent<T = unknown> {
  type: WmsEventType
  payload: T
  tenantId: string
  warehouseId?: string
  timestamp: string
}

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error'

interface UseWebSocketOptions {
  /** Called for every event received */
  onEvent?: (event: WmsEvent) => void
  /** Auto-reconnect delay in ms (default: 3000) */
  reconnectDelay?: number
  /** Max reconnect attempts (default: 10) */
  maxAttempts?: number
  /** Enabled flag (default: true) */
  enabled?: boolean
}

const HTTP_BASE = (process.env.NEXT_PUBLIC_WS_URL ?? 'http://localhost:3030').replace(/^ws/i, 'http')

/** Global event emitter so multiple components can subscribe without multiple connections. */
const listeners = new Set<(e: WmsEvent) => void>()
let session: RealtimeSession | null = null
let globalStatus: ConnectionStatus = 'disconnected'
let activeToken: string | null = null
/** The connection broke at least once: changes sent meanwhile are lost, also when a new token opens a new socket. */
let dropped = false

const EXPIRED_RETRY_MS = 5_000
const REFUSED_RETRY_MS = 60_000

function sharedSession(): RealtimeSession {
  session ??= new RealtimeSession(
    (url, opts) => {
      const socket = io(url, { ...opts, transports: ['websocket'] })
      let retry: ReturnType<typeof setTimeout> | undefined
      let closed = false
      /** The new token opens a new socket. A refused refresh signs out; any other failure is worth another try. */
      const renew = (delay: number) => {
        retry = setTimeout(() => {
          refreshAccessToken().catch((error: { response?: { status?: number } }) => {
            if (!closed && error?.response?.status !== 401) renew(REFUSED_RETRY_MS)
          })
        }, delay)
      }
      socket.on('disconnect', (reason) => {
        globalStatus = 'disconnected'
        dropped = true
        // Socket.IO does not come back by itself when the server closed the connection.
        if (reason !== 'io server disconnect') return
        if (useAuthStore.getState().isAuthenticated()) retry = setTimeout(() => socket.connect(), REFUSED_RETRY_MS)
        else renew(EXPIRED_RETRY_MS)
      })
      // Sent only after the token is accepted; 'connect' comes before the check.
      socket.on('connected', () => {
        globalStatus = 'connected'
        // These messages are not kept on the server: after a break read the data again.
        if (!dropped) return
        dropped = false
        for (const type of ['inventory.changed', 'tasks.changed', 'orders.changed'] as const) {
          const resync: WmsEvent = { type, payload: {}, tenantId: '', timestamp: '' }
          listeners.forEach((fn) => fn(resync))
        }
      })
      return {
        on(event, cb) {
          socket.on(event, cb)
        },
        disconnect() {
          closed = true
          globalStatus = 'disconnected'
          clearTimeout(retry)
          socket.disconnect()
        },
        replay(after) {
          return new Promise((resolve) => {
            socket.timeout(3000).emit('replay', after, (err: Error | null, rows?: WireEvent[]) => {
              resolve(err ? [] : (rows ?? []))
            })
          })
        },
      }
    },
    `${HTTP_BASE}/ws`,
    (event) => {
      const taskId = event.type === 'task.completed' && event.payload?.taskId
      // This tab has already told about it, by the answer to its own request: only the data is read again.
      const told = taskId && !announceOnce(`task.completed:${taskId}`)
      const shown = (told ? { ...event, type: 'tasks.changed' } : event) as WmsEvent
      listeners.forEach((fn) => fn(shown))
    },
  )
  return session
}

function connectGlobal(token: string) {
  if (activeToken === token && globalStatus === 'connected') return
  activeToken = token
  globalStatus = 'connecting'
  sharedSession().start(token)
}

function disconnectGlobal() {
  activeToken = null
  sharedSession().stop()
  globalStatus = 'disconnected'
}

/**
 * Hook that connects to the WMS WebSocket server and receives real-time events.
 *
 * Usage:
 * ```ts
 * const { status } = useWmsWebSocket({
 *   onEvent: (e) => {
 *     if (e.type === 'task.assigned') queryClient.invalidateQueries({ queryKey: ['tasks'] })
 *   }
 * })
 * ```
 */
export function useWmsWebSocket(options: UseWebSocketOptions = {}) {
  const {
    onEvent,
    enabled = true,
  } = options

  const { accessToken } = useAuthStore()
  const [status, setStatus] = useState<ConnectionStatus>(globalStatus)
  const onEventRef = useRef(onEvent)
  onEventRef.current = onEvent

  // Register this component's listener
  useEffect(() => {
    const listener = (e: WmsEvent) => onEventRef.current?.(e)
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }, [])

  // Connect / disconnect based on auth + enabled flag
  useEffect(() => {
    if (!enabled || !accessToken) {
      disconnectGlobal()
      return
    }
    connectGlobal(accessToken)

    // Poll status for display purposes
    const interval = setInterval(() => {
      setStatus(globalStatus)
    }, 1000)

    return () => {
      clearInterval(interval)
      // Only fully disconnect when no listeners remain
      if (listeners.size === 0) disconnectGlobal()
    }
  }, [enabled, accessToken])

  /** Manually send a message to the server */
  const send = useCallback((data: unknown) => {
    void data
  }, [])

  return { status, send }
}
