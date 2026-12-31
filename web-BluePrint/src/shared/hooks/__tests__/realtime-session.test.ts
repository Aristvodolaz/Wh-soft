import { RealtimeSession, type RealtimeSocket, type WireEvent } from '../realtime-session'

function harness() {
  const received: WireEvent[] = []
  const sockets: Array<RealtimeSocket & { fire: (event: string, payload?: unknown) => void; disconnected: boolean; auth: string }> = []
  let missed: WireEvent[] = []
  const session = new RealtimeSession(
    (_url, opts) => {
      const handlers = new Map<string, (payload?: unknown) => void>()
      const socket = {
        disconnected: false,
        auth: opts.auth.token,
        on(event: string, cb: (payload?: unknown) => void) {
          handlers.set(event, cb)
        },
        disconnect() {
          this.disconnected = true
        },
        replay: async () => missed,
        fire(event: string, payload?: unknown) {
          handlers.get(event)?.(payload)
        },
      }
      sockets.push(socket)
      return socket
    },
    'http://localhost:3030/ws',
    (event) => received.push(event),
  )
  return {
    session,
    sockets,
    received,
    setMissed(events: WireEvent[]) {
      missed = events
    },
  }
}

const event = (id: string, tenantId = 'tenant-a'): WireEvent => ({
  id,
  type: 'order.shipped',
  payload: {},
  tenantId,
  timestamp: `2026-06-01T00:00:0${id}.000Z`,
})

describe('RealtimeSession', () => {
  it('loads missed events once the server has accepted the token, and does not deliver them twice', async () => {
    const box = harness()
    box.setMissed([event('1'), event('2')])
    box.session.start('token-a')
    box.sockets[0].fire('connect')
    await Promise.resolve()
    await Promise.resolve()
    expect(box.received).toEqual([]) // the server does not listen for 'replay' yet
    box.sockets[0].fire('connected', { timestamp: '2026-06-01T00:00:00.000Z' })
    await Promise.resolve()
    await Promise.resolve()
    expect(box.received.map((item) => item.id)).toEqual(['1', '2'])
    box.sockets[0].fire('event', event('2'))
    expect(box.received).toHaveLength(2)
  })

  it('after a break asks for everything since it connected, even when no event had come', () => {
    const box = harness()
    box.session.start('token-a')
    const replay = jest.fn(async () => [] as WireEvent[])
    box.sockets[0].replay = replay
    box.sockets[0].fire('connected', { timestamp: '2026-06-01T00:00:00.000Z' })
    box.sockets[0].fire('connected', { timestamp: '2026-06-01T00:05:00.000Z' })
    expect(replay.mock.calls).toEqual([[{ at: null, id: null }], [{ at: '2026-06-01T00:00:00.000Z', id: null }]])
  })

  it('does not reconnect after logout and replaces the socket when the token changes', () => {
    const box = harness()
    box.session.start('token-a')
    box.session.stop()
    expect(box.sockets[0].disconnected).toBe(true)
    box.sockets[0].fire('connect')
    box.session.start('token-b')
    expect(box.sockets[0].disconnected).toBe(true)
    expect(box.sockets[1].auth).toBe('token-b')
    expect(box.sockets).toHaveLength(2)
  })
})
