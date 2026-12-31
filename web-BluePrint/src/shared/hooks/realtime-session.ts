export interface WireEvent {
  id: string
  type: string
  payload: Record<string, unknown>
  tenantId: string
  timestamp: string
}

export interface EventCursor {
  at: string | null
  id: string | null
}

export interface RealtimeSocket {
  on(event: string, cb: (payload?: unknown) => void): void
  disconnect(): void
  replay?: (after: EventCursor) => Promise<WireEvent[]>
}

export type ConnectFn = (
  url: string,
  opts: { auth: { token: string }; reconnection: true },
) => RealtimeSocket

/**
 * One Socket.IO connection for the signed-in user.
 * A dropped connection comes back by itself. Logout disconnects and does not reconnect. A new token replaces the socket.
 * Events already seen, including those loaded after a reconnect, are delivered once.
 */
export class RealtimeSession {
  private socket: RealtimeSocket | null = null
  private token: string | null = null
  private stopped = true
  private lastAt: string | null = null
  private lastId: string | null = null
  private readonly seen = new Set<string>()

  constructor(
    private readonly connect: ConnectFn,
    private readonly url: string,
    private readonly onEvent: (event: WireEvent) => void,
  ) {}

  start(token: string): void {
    if (!this.stopped && this.token === token && this.socket) return
    this.stopped = false
    this.token = token
    this.socket?.disconnect()
    const socket = this.connect(this.url, { auth: { token }, reconnection: true })
    this.socket = socket
    // Sent once the token is accepted: only then does the server listen for 'replay'.
    socket.on('connected', (payload) => {
      void this.pull()
      // Server time of the connection: the point to catch up from when no event has come yet.
      this.lastAt ??= (payload as { timestamp?: string } | undefined)?.timestamp ?? null
    })
    socket.on('event', (payload) => {
      if (payload && typeof payload === 'object') this.take(payload as WireEvent)
    })
  }

  stop(): void {
    this.stopped = true
    this.token = null
    this.socket?.disconnect()
    this.socket = null
  }

  private async pull(): Promise<void> {
    const socket = this.socket
    if (this.stopped || !socket?.replay) return
    const missed = await socket.replay({ at: this.lastAt, id: this.lastId })
    if (this.stopped || this.socket !== socket) return
    for (const event of missed) this.take(event)
  }

  private take(event: WireEvent): void {
    if (!event.id || this.seen.has(event.id)) return
    this.seen.add(event.id)
    this.lastAt = event.timestamp
    this.lastId = event.id
    this.onEvent(event)
  }
}
