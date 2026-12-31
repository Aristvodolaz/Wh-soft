import { act, render } from '@testing-library/react'
import { io } from 'socket.io-client'
import { refreshAccessToken } from '@/shared/api/interceptors'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { useWmsWebSocket } from '../use-websocket'

jest.mock('socket.io-client', () => ({ io: jest.fn() }))
jest.mock('@/shared/api/interceptors', () => ({ refreshAccessToken: jest.fn() }))

const refresh = refreshAccessToken as jest.Mock

interface FakeSocket {
  url: string
  options: { auth?: { token?: string }; query?: unknown }
  connects: number
  fire: (event: string, payload?: unknown) => void
}
const sockets: FakeSocket[] = []

;(io as jest.Mock).mockImplementation((url: string, options: FakeSocket['options']) => {
  const handlers: Record<string, Array<(payload?: unknown) => void>> = {}
  const fire = (event: string, payload?: unknown) => (handlers[event] ?? []).forEach((cb) => cb(payload))
  const fake: FakeSocket = { url, options, connects: 0, fire }
  sockets.push(fake)
  return {
    on: (event: string, cb: (payload?: unknown) => void) => void (handlers[event] ??= []).push(cb),
    connect: () => void (fake.connects += 1),
    disconnect: () => fire('disconnect', 'io client disconnect'),
    timeout: () => ({ emit: (_e: string, _a: unknown, ack: (err: null, rows: never[]) => void) => ack(null, []) }),
  }
})

const token = (name: string, expiresIn: number) =>
  `h.${btoa(JSON.stringify({ sub: name, exp: Math.floor(Date.now() / 1000) + expiresIn }))}.${name}`

const events: string[] = []
function Listener() {
  useWmsWebSocket({ onEvent: (event) => events.push(event.type) })
  return null
}
const signIn = (accessToken: string | null) => act(() => useAuthStore.setState({ accessToken }))

describe('useWmsWebSocket', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    sockets.length = 0
    events.length = 0
    refresh.mockReset().mockResolvedValue('new')
  })
  afterEach(() => {
    signIn(null)
    jest.useRealTimers()
  })

  it('sends the token in the handshake, never in the address', () => {
    const secret = token('a', 3600)
    signIn(secret)
    render(<Listener />)
    expect(sockets).toHaveLength(1)
    expect(sockets[0].options.auth).toEqual({ token: secret })
    expect(sockets[0].url).not.toContain('token')
    expect(sockets[0].options.query).toBeUndefined()
  })

  it('asks for a new token when the server refuses an expired one, then re-reads the data once', () => {
    signIn(token('old', -10))
    render(<Listener />)
    act(() => sockets[0].fire('disconnect', 'io server disconnect'))
    act(() => void jest.advanceTimersByTime(5_000))
    expect(refresh).toHaveBeenCalledTimes(1)

    signIn(token('new', 3600))
    expect(sockets).toHaveLength(2)
    act(() => sockets[1].fire('connect'))
    expect(events).toEqual([]) // not accepted yet
    act(() => sockets[1].fire('connected', { timestamp: '2026-06-01T00:00:00.000Z' }))
    act(() => sockets[1].fire('connected', { timestamp: '2026-06-01T00:00:00.000Z' }))
    expect(events).toEqual(['inventory.changed', 'tasks.changed', 'orders.changed'])
  })

  it('asks for a new token again when the server was busy, but not after a refusal', async () => {
    refresh.mockRejectedValueOnce({ response: { status: 503 } }).mockRejectedValueOnce({ response: { status: 401 } })
    signIn(token('old', -10))
    render(<Listener />)
    act(() => sockets[0].fire('disconnect', 'io server disconnect'))
    const pass = async (ms: number) => {
      jest.advanceTimersByTime(ms)
      await Promise.resolve() // the refresh fails
      await Promise.resolve() // and is handled
    }
    await pass(5_000)
    expect(refresh).toHaveBeenCalledTimes(1)
    await pass(60_000)
    expect(refresh).toHaveBeenCalledTimes(2)
    await pass(300_000)
    expect(refresh).toHaveBeenCalledTimes(2)
  })

  it('tries a refused valid token again in a minute, and never after sign-out', () => {
    signIn(token('valid', 3600))
    render(<Listener />)
    act(() => sockets[0].fire('disconnect', 'io server disconnect'))
    act(() => void jest.advanceTimersByTime(60_000))
    expect(sockets[0].connects).toBe(1)
    expect(refresh).not.toHaveBeenCalled()

    act(() => sockets[0].fire('disconnect', 'io server disconnect'))
    signIn(null)
    act(() => void jest.advanceTimersByTime(120_000))
    expect(sockets[0].connects).toBe(1)
    expect(sockets).toHaveLength(1)
  })
})
