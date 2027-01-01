import { act, screen } from '@testing-library/react'
import toast from 'react-hot-toast'
import { io } from 'socket.io-client'
import { render } from '@/__tests__/test-utils'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { tasksApi } from '@/features/tasks/api/tasks-api'
import { useTaskTransition } from '@/features/tasks/api/use-tasks'
import { AppLayout } from '../app-layout'

jest.mock('socket.io-client', () => ({ io: jest.fn() }))
jest.mock('@/shared/api/interceptors', () => ({ refreshAccessToken: jest.fn() }))
jest.mock('../sidebar', () => ({ Sidebar: () => null }))
jest.mock('../topbar', () => ({ Topbar: () => null }))
jest.mock('@/shared/ui/command-palette', () => ({ CommandPalette: () => null }))

const handlers: Record<string, (payload?: unknown) => void> = {}
/** What the server kept while the connection was down. */
let missed: unknown[] = []
;(io as jest.Mock).mockImplementation(() => ({
  on: (event: string, cb: (payload?: unknown) => void) => {
    const earlier = handlers[event]
    handlers[event] = (payload) => { earlier?.(payload); cb(payload) }
  },
  connect: () => undefined,
  disconnect: () => undefined,
  timeout: () => ({ emit: (_e: string, _a: unknown, ack: (err: null, rows: unknown[]) => void) => ack(null, missed) }),
}))

const completed = (taskId: string, id = `e-${taskId}`) => ({
  id, type: 'task.completed', payload: { taskId }, tenantId: 't', timestamp: '2027-01-01T10:00:00.000Z',
})
const live = (event: unknown) => act(async () => handlers.event(event))

function Finish({ id }: { id: string }) {
  const { complete } = useTaskTransition()
  return <button onClick={() => complete.mutate({ id })}>{`finish ${id}`}</button>
}
const finish = (id: string) => act(async () => screen.getByText(`finish ${id}`).click())
const told = () => (toast.success as jest.Mock).mock.calls.filter(([text]) => text === 'Задача выполнена')

beforeEach(() => {
  for (const key of Object.keys(handlers)) delete handlers[key]
  missed = []
  ;(toast.success as jest.Mock).mockClear()
  jest.spyOn(tasksApi, 'complete').mockImplementation(async ({ id }) => ({ id }) as never)
  useAuthStore.setState({ accessToken: `h.${btoa(JSON.stringify({ sub: 'u', exp: 4_000_000_000 }))}.s` })
})
afterEach(() => act(() => useAuthStore.setState({ accessToken: null })))

const open = (...ids: string[]) =>
  render(<AppLayout>{ids.map((id) => <Finish key={id} id={id} />)}</AppLayout>)

it('the answer first, the live event second: one notice', async () => {
  open('a1')
  await finish('a1')
  await live(completed('a1'))
  expect(told()).toHaveLength(1)
})

it('the live event first, the answer second: one notice', async () => {
  open('a2')
  await live(completed('a2'))
  await finish('a2')
  expect(told()).toHaveLength(1)
})

it('the event comes only after a reconnect: still one notice', async () => {
  open('a3')
  await finish('a3')
  missed = [completed('a3', 'kept-by-server')]
  await act(async () => { handlers.disconnect('transport close'); handlers.connected({ timestamp: '2027-01-01T09:00:00.000Z' }) })
  expect(told()).toHaveLength(1)
})

it('two tasks give two notices, also when a colleague finished the second', async () => {
  open('a4')
  await finish('a4')
  await live(completed('a4'))
  await live(completed('a5'))
  expect(told()).toHaveLength(2)
})
