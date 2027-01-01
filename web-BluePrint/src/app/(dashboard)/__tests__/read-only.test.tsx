import { act, screen, waitFor } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import type { Task } from '@/entities/task/types'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { microApi } from '@/features/micro/api/micro-api'
import { Button } from '@/shared/ui/button'
import { TasksTable } from '@/widgets/tasks/tasks-table'
import DashboardLayout from '../layout'

jest.mock('@/widgets/layout/app-layout', () => ({ AppLayout: ({ children }: { children: React.ReactNode }) => children }))

const task = { id: 't1', title: 'Отбор', type: 'PICK', status: 'ASSIGNED', priority: 'NORMAL' } as Task
const caps = (subscriptionStatus: string, readOnly: boolean) =>
  jest.spyOn(microApi, 'capabilities').mockResolvedValue({ subscriptionStatus, readOnly, trialEndsAt: null, capabilities: [], operationalProfile: 'WMS' })

const open = () =>
  render(
    <DashboardLayout>
      <TasksTable tasks={[task]} />
      <Button>Выгрузить</Button>
    </DashboardLayout>,
  )
const start = () => screen.getByRole('button', { name: 'Начать: Отбор' })

beforeEach(() => useAuthStore.setState({ ready: true, accessToken: `h.${btoa(JSON.stringify({ sub: 'u', exp: 4_000_000_000 }))}.s` }))
afterEach(() => {
  jest.useRealTimers()
  jest.restoreAllMocks()
})

it.each([
  ['EXPIRED', 'Срок подписки или пробного периода истёк'],
  ['READ_ONLY', 'Включён режим «Только чтение»'],
])('%s: changes are off and say why, reading and export work', async (status, reason) => {
  caps(status, true)
  open()
  await waitFor(() => expect(start()).toBeDisabled())
  expect(start()).toHaveAttribute('title', expect.stringContaining(reason))
  expect(start()).toHaveAccessibleDescription(expect.stringContaining(reason))
  expect(screen.getByRole('button', { name: 'Выгрузить' })).toBeEnabled()
})

it('an open page notices the end of the trial and the return of access', async () => {
  jest.useFakeTimers()
  caps('TRIAL', false)
  open()
  await act(async () => void (await jest.advanceTimersByTimeAsync(0)))
  expect(start()).toBeEnabled()
  expect(start()).toHaveAttribute('title', 'Начать')

  caps('EXPIRED', true)
  await act(async () => void (await jest.advanceTimersByTimeAsync(61_000)))
  expect(start()).toBeDisabled()

  caps('ACTIVE', false)
  await act(async () => void (await jest.advanceTimersByTimeAsync(61_000)))
  expect(start()).toBeEnabled()
})
