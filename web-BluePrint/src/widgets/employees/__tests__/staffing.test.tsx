import { AxiosError, type AxiosAdapter, type AxiosResponse } from 'axios'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import type { EmployeeCard, WorkloadForecast } from '@/features/employees/api/use-workload'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { apiClient } from '@/shared/api/client'
import { DistributionModal } from '../distribution-modal'
import { EmployeeCardPanel } from '../employee-card-panel'
import { ForecastPanel } from '../forecast-panel'

const original = apiClient.defaults.adapter
const posted: unknown[] = []
afterEach(() => {
  apiClient.defaults.adapter = original
  posted.length = 0
})
const serve = (answer: (url: string) => [number, unknown]) => {
  apiClient.defaults.adapter = (async (config) => {
    if (config.method === 'post') posted.push(JSON.parse(config.data))
    const [status, data] = config.method === 'post' ? [200, { assigned: 1, skipped: [] }] : answer(config.url ?? '')
    const response = { status, statusText: '', headers: {}, config, data } as AxiosResponse
    if (status >= 400) throw new AxiosError('refused', undefined, config, null, response)
    return response
  }) as AxiosAdapter
}

describe('DistributionModal', () => {
  const person = (userId: string, name: string, allowedTypes: string[]) => ({
    userId, name, role: 'WORKER', shiftEnd: '2026-12-31T20:00:00Z', tasks: 1, queuedMinutes: 10,
    capacityMinutes: 30, loadPct: 33, coefficient: 2, allowedTypes,
  })
  const task = (id: string, type: string, userId: string | null, reason: string | null = null) => ({
    id, title: id, type, priority: 'URGENT', dueAt: null, normMinutes: 5, userId, reason,
  })

  it('lets the manager correct the proposal and sends only the chosen owners', async () => {
    serve(() => [200, {
      generatedAt: '2026-12-31T10:00:00Z',
      employees: [person('w', 'Анна', ['PICK']), person('m', 'Мария', ['PICK', 'COUNT'])],
      tasks: [task('t1', 'PICK', 'w'), task('t2', 'PICK', 'w'), task('t3', 'COUNT', null, 'NO_TIME')],
      freeTasks: 3,
    }])
    const onClose = jest.fn()
    render(<DistributionModal warehouseId="w1" onClose={onClose} />)
    const anna = async () =>
      within(await screen.findByRole('table', { name: 'Загрузка сотрудников' })).getByText('Анна').closest('tr')
    expect(await anna()).toHaveTextContent('30 мин') // 10 now + two tasks of 5 at half the pace
    expect(screen.getByText('У подходящих людей не осталось времени до конца смены')).toBeInTheDocument()

    const count = screen.getByLabelText('Исполнитель: t3')
    expect(within(count).queryByRole('option', { name: 'Анна' })).toBeNull() // no right to count
    fireEvent.change(count, { target: { value: 'm' } })
    fireEvent.change(screen.getByLabelText('Исполнитель: t2'), { target: { value: '' } })
    expect(await anna()).toHaveTextContent('20 мин')
    expect(posted).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: 'Назначить: 2' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(posted).toEqual([{ assignments: [{ userId: 'w', taskIds: ['t1'] }, { userId: 'm', taskIds: ['t3'] }] }])
  })
})

describe('ForecastPanel', () => {
  it('shows volume, people, shortage and who goes where for the chosen day', () => {
    const day = {
      day: '2026-12-31', tasks: 3, expectedTasks: 6.4, normMinutes: 100, projectedMinutes: 130, capacityMinutes: 60,
      loadPct: 217, fteNeeded: 1.02, fteAvailable: 1, fteShortage: 1, fteSurplus: 0, status: 'OVERLOAD' as const,
      byType: { PICK: { tasks: 3, expectedTasks: 6.4, normMinutes: 100, minutes: 130, uncoveredMinutes: 70 } },
      employees: [{
        userId: 'a', name: 'Анна', coefficient: 1.3, assignedTasks: 0, projectedMinutes: 0, capacityMinutes: 60,
        plan: [{ type: 'PICK', minutes: 60 }],
      }],
    }
    const calm = { ...day, day: '2027-01-01', fteNeeded: 0, fteShortage: 0, fteSurplus: 2, byType: {}, employees: [] }
    render(<ForecastPanel forecast={{ generatedAt: '', historyWeeks: 4, days: [day, calm] } as WorkloadForecast} />)
    const rows = within(screen.getByRole('table', { name: 'Прогноз по дням' })).getAllByRole('row')
    expect(rows[1]).toHaveTextContent('3 + ещё около 6')
    expect(rows[1]).toHaveTextContent('+30 мин')
    expect(rows[1]).toHaveTextContent('1,1') // rounded up
    expect(rows[1]).toHaveTextContent('Не хватает: 1')
    expect(rows[2]).toHaveTextContent('Свободных: 2')
    expect(rows[2]).not.toHaveTextContent('-0')
    expect(screen.getByRole('table', { name: 'Рекомендуемое распределение сотрудников' })).toHaveTextContent('Сборка 1 ч')
    expect(screen.getByRole('table', { name: 'Загрузка по типам операций' })).toHaveTextContent('1 ч 10 мин')
    fireEvent.click(within(rows[2]).getByRole('button'))
    expect(screen.getByText(/На этот день смен нет/)).toBeInTheDocument()
  })
})

describe('EmployeeCardPanel', () => {
  const few = {
    completed: 2, failed: 0, timed: 2, factMinutes: 10, normMinutes: 8, speedPct: null, qualityPct: 100,
    avgMinutes: null, avgNormMinutes: null,
  }
  const card: EmployeeCard = {
    name: 'Анна', role: 'WORKER' as never, isActive: true, timeZone: 'Asia/Vladivostok', access: null,
    attached: [{ id: 'w1', name: 'Юг' }], minTimedTasks: 5, days: 30, total: few, rejectedOperations: 1,
    coefficient: null, byType: [], weeks: [{ ...few, week: '2026-12-28' }], currentShift: null, nextShift: null,
    shifts: [{ ...few, id: 's', startsAt: '2026-12-30T22:00:00Z', endsAt: '2026-12-31T07:00:00Z' }],
  }
  beforeEach(() => useAuthStore.setState({ selectedWarehouseId: 'w1' }))

  it('says that there is little data instead of a number, shifts in the zone of the organization', async () => {
    serve((url) => [200, url.includes('/workforce/employees/u1') ? card : { items: [{ id: 'w1', name: 'Юг' }], nextCursor: null }])
    render(<EmployeeCardPanel employeeId="u1" fallback="старые показатели" />)
    expect(await screen.findByText('Все склады')).toBeInTheDocument()
    expect(screen.getAllByText('Мало данных').length).toBeGreaterThanOrEqual(3)
    expect(screen.getByRole('table', { name: 'История смен' })).toHaveTextContent('31.12, 08:00')
  })

  it('falls back when the plan has no workforce module', async () => {
    serve((url) => (url.includes('/workforce/') ? [403, {}] : [200, { items: [], nextCursor: null }]))
    render(<EmployeeCardPanel employeeId="u1" fallback="старые показатели" />)
    expect(await screen.findByText('старые показатели')).toBeInTheDocument()
  })
})
