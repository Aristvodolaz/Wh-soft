import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { EmployeeLive, WorkforceLive } from '@/features/employees/api/use-workload'
import { TaskType } from '@/entities/task/types'
import { Role } from '@/entities/auth/types'
import { ShiftForm, shiftTimes } from '../shift-form'
import { ShiftList } from '../shift-list'
import { StaffForm } from '../staff-form'
import { WorkloadPanel } from '../workload-panel'

const none = { completed: 0, failed: 0, timed: 0, factMinutes: 0, normMinutes: 0, speedPct: null, qualityPct: null }
const person = (name: string, over: Partial<EmployeeLive> = {}): EmployeeLive => ({
  queuedMinutes: 0, capacityMinutes: 100, userId: name, name, shiftStart: '2026-12-24T05:00:00Z', shiftEnd: '2026-12-24T14:00:00Z',
  current: null, queue: 0, loadPct: 10, idleMinutes: 0, alerts: [], shift: none, ...over,
})
const live = (employees: EmployeeLive[], over: Partial<WorkforceLive> = {}): WorkforceLive => ({
  generatedAt: '2026-12-24T09:00:00Z', employees, staff: [], shifts: [], unassignedTasks: 4, offShiftTasks: 0, rating: [], ...over,
})

describe('WorkloadPanel', () => {
  it('puts people who need attention first and says why in words', () => {
    render(<WorkloadPanel live={live([
      person('Анна', {
        current: { title: 'Заказ 7', type: TaskType.PICK, minutes: 12, normMinutes: 20 },
        shift: { ...none, completed: 3, factMinutes: 90, normMinutes: 75, speedPct: 83, qualityPct: 100 },
      }),
      person('Борис', { idleMinutes: 75, alerts: ['UNDERLOAD', 'IDLE'] }),
    ])} />)
    const rows = within(screen.getByRole('table', { name: 'Сотрудники сейчас' })).getAllByRole('row')
    expect(rows[1]).toHaveTextContent('Борис')
    expect(rows[1]).toHaveTextContent('Недогрузка')
    expect(rows[1]).toHaveTextContent('Без задачи 1 ч 15 мин')
    expect(rows[2]).toHaveTextContent('Сборка · 12 мин, норма 20 мин')
    expect(rows[2]).toHaveTextContent('1 ч 30 мин, норма 1 ч 15 мин')
    expect(rows[2]).toHaveTextContent('В норме')
    expect(within(screen.getByRole('table', { name: 'Рейтинг за смену' })).getAllByRole('row')).toHaveLength(2)
  })

  it('does not count or judge a person who works off shift', () => {
    render(<WorkloadPanel live={live([person('Вера', { shiftStart: null, shiftEnd: null, loadPct: null })])} />)
    expect(screen.getByText('Вне смены')).toBeInTheDocument()
    expect(screen.queryByText('В норме')).not.toBeInTheDocument()
  })
})

describe('ShiftForm', () => {
  it('moves the end of a night shift to the next day', () => {
    const { startsAt, endsAt } = shiftTimes('2026-12-24', '20:00', '08:00')
    expect(Date.parse(endsAt) - Date.parse(startsAt)).toBe(12 * 3_600_000)
  })

  it('stays open when the server refuses the shift', async () => {
    const onClose = jest.fn()
    const onSave = jest.fn().mockRejectedValueOnce(new Error('no')).mockResolvedValue(undefined)
    render(<ShiftForm staff={[{ userId: 'u1', name: 'Анна' }]} busy={false} onSave={onSave} onClose={onClose} />)
    fireEvent.change(screen.getByLabelText(/Сотрудник/), { target: { value: 'u1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Назначить' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u1' })))
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Назначить' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})

describe('ShiftList', () => {
  const hour = 3_600_000
  const at = (h: number) => new Date(Date.now() + h * hour).toISOString()
  const running = { id: 's1', userId: 'u1', startsAt: at(-1), endsAt: at(5) }
  const planned = { id: 's2', userId: 'u1', startsAt: at(24), endsAt: at(32) }
  const staff = [{ userId: 'u1', name: 'Анна' }]

  it('ends a running shift and cancels a planned one, each after a confirmation', async () => {
    const onCancel = jest.fn().mockResolvedValue(undefined)
    render(<ShiftList shifts={[running, planned]} staff={staff} canEdit busy={false} onCancel={onCancel} />)
    fireEvent.click(screen.getByRole('button', { name: 'Завершить' }))
    expect(screen.getByRole('dialog')).toHaveTextContent('Завершить смену сейчас?')
    expect(onCancel).not.toHaveBeenCalled()
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Завершить' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    fireEvent.click(screen.getByRole('button', { name: 'Отменить' }))
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Отменить смену' }))
    await waitFor(() => expect(onCancel.mock.calls).toEqual([[running], [planned]]))
  })

  it('gives a reader no buttons', () => {
    render(<ShiftList shifts={[running]} staff={staff} canEdit={false} busy={false} onCancel={jest.fn()} />)
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('StaffForm', () => {
  it('offers only active people who are not on the warehouse yet', () => {
    const user = (id: string, isActive = true) => ({
      id, isActive, email: null, firstName: id, lastName: 'X', role: Role.WORKER, lastLoginAt: null, createdAt: '',
    })
    const onChange = jest.fn()
    render(
      <StaffForm
        staff={[{ userId: 'here', name: 'here X' }]}
        users={[user('here'), user('new'), user('gone', false)]}
        busy={false}
        onChange={onChange}
        onClose={jest.fn()}
      />,
    )
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Выберите сотрудника', 'new X'])
    fireEvent.change(screen.getByLabelText(/Добавить/), { target: { value: 'new' } })
    fireEvent.click(screen.getByRole('button', { name: 'Привязать' }))
    fireEvent.click(screen.getByRole('button', { name: 'Отвязать: here X' }))
    expect(onChange.mock.calls).toEqual([['new', true], ['here', false]])
  })
})
