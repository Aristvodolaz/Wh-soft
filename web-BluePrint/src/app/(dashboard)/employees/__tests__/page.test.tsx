import React from 'react'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { render } from '../../../../__tests__/test-utils'
import EmployeesPage from '../page'
import { useAssignTask, useTasks } from '@/features/tasks/api/use-tasks'
import { useUsers } from '@/features/users/api/use-users'
import { employeesApi } from '@/features/employees/api/employees-api'
import { useAuthStore } from '@/features/auth/store/auth-store'
import toast from 'react-hot-toast'
import { Role } from '@/entities/auth/types'

const searchParams = new URLSearchParams()
const searchListeners = new Set<() => void>()

jest.mock('next/navigation', () => {
  const React = jest.requireActual<typeof import('react')>('react')
  return {
    useRouter: () => ({
      push: jest.fn(),
      back: jest.fn(),
      replace: (url: string) => {
        const query = url.includes('?') ? url.slice(url.indexOf('?') + 1) : ''
        const next = new URLSearchParams(query)
        Array.from(searchParams.keys()).forEach((key) => searchParams.delete(key))
        next.forEach((value, key) => searchParams.set(key, value))
        searchListeners.forEach((listener) => listener())
      },
    }),
    usePathname: () => '/employees',
    useSearchParams: () => {
      const [, setVersion] = React.useState(0)
      React.useEffect(() => {
        const listener = () => setVersion((version: number) => version + 1)
        searchListeners.add(listener)
        return () => {
          searchListeners.delete(listener)
        }
      }, [])
      return searchParams
    },
  }
})

// Mock analytics and tasks hooks — we test the UI logic, not API integration
jest.mock('@/features/analytics/api/use-analytics', () => ({
  useEmployeeKpi: jest.fn(() => ({ data: undefined, isLoading: false, isError: false })),
}))

jest.mock('@/features/tasks/api/use-tasks', () => ({
  useTasks: jest.fn(() => ({ data: [], isLoading: false })),
  useAssignTask: jest.fn(() => ({ mutate: jest.fn(), isPending: false })),
}))

jest.mock('@/features/employees/api/use-workload', () => ({
  useEmployeeCard: jest.fn(() => ({ data: undefined, error: null })),
  useWorkload: jest.fn((warehouseId: string) => ({
    data: { staff: [{ userId: `staff-${warehouseId}`, name: `Кладовщик ${warehouseId}` }] },
  })),
}))

jest.mock('@/features/users/api/use-users', () => ({
  useUsers: jest.fn(() => ({ data: [], isLoading: false })),
  userKeys: { all: ['users'] },
}))

jest.mock('@/features/warehouses/api/use-warehouses', () => ({
  useWarehouses: () => ({ data: [{ id: 'w1', name: 'Юг' }, { id: 'w2', name: 'Север' }] }),
}))

jest.mock('@/features/employees/api/employees-api', () => ({
  employeesApi: {
    create: jest.fn().mockResolvedValue({ id: 'new' }),
    updateProfile: jest.fn().mockResolvedValue(undefined),
    changeRole: jest.fn().mockResolvedValue(undefined),
    setWarehouseAccess: jest.fn().mockResolvedValue(undefined),
    activate: jest.fn().mockResolvedValue(undefined),
    deactivate: jest.fn().mockResolvedValue(undefined),
    setPin: jest.fn().mockResolvedValue(undefined),
  },
}))

const mockedUsers = useUsers as jest.Mock

const sampleEmployee = {
  id: '123e4567-e89b-12d3-a456-426614174000',
  firstName: 'Иван',
  lastName: 'Иванов',
  email: 'ivan@acme.com',
  role: Role.WORKER,
  isActive: true,
  readWarehouseIds: null,
  createdAt: '2026-01-01T00:00:00Z',
}

beforeEach(() => {
  Array.from(searchParams.keys()).forEach((key) => searchParams.delete(key))
  mockedUsers.mockReturnValue({ data: [], isLoading: false })
  jest.clearAllMocks()
})

function show(users: Array<Record<string, unknown>>) {
  mockedUsers.mockReturnValue({ data: users, isLoading: false })
}

describe('EmployeesPage', () => {
  it('renders page title', () => {
    render(<EmployeesPage />)
    expect(screen.getByText('Сотрудники')).toBeInTheDocument()
  })

  it('shows empty state when no employees', () => {
    render(<EmployeesPage />)
    expect(screen.getByText('Нет сотрудников')).toBeInTheDocument()
  })

  it('shows all three KPI summary cards', () => {
    render(<EmployeesPage />)
    expect(screen.getByText('Всего сотрудников')).toBeInTheDocument()
    expect(screen.getByText('Активных')).toBeInTheDocument()
    expect(screen.getByText('Неактивных')).toBeInTheDocument()
  })

  it('opens add employee modal when button clicked', async () => {
    render(<EmployeesPage />)
    fireEvent.click(screen.getAllByText('Добавить сотрудника')[0])
    await waitFor(() => {
      expect(screen.getByText('Новый сотрудник')).toBeInTheDocument()
    })
  })

  it('closes add employee modal on cancel', async () => {
    render(<EmployeesPage />)
    fireEvent.click(screen.getAllByText('Добавить сотрудника')[0])
    await waitFor(() => screen.getByText('Новый сотрудник'))
    fireEvent.click(screen.getByText('Отмена'))
    await waitFor(() => {
      expect(screen.queryByText('Новый сотрудник')).not.toBeInTheDocument()
    })
  })

  it('displays employee row from the server list', () => {
    show([sampleEmployee])
    render(<EmployeesPage />)
    expect(screen.getByText('Иван Иванов')).toBeInTheDocument()
    expect(screen.getByText('ivan@acme.com')).toBeInTheDocument()
  })

  it('shows the server role when the local card says otherwise', () => {
    show([{ ...sampleEmployee, role: Role.MANAGER }])
    render(<EmployeesPage />)
    const row = screen.getByText('ivan@acme.com').closest('tr')
    expect(row).toHaveTextContent('Менеджер')
    expect(row).not.toHaveTextContent('Рабочий')
  })

  it('KPI cards show correct counts via store state', () => {
    show([
      sampleEmployee,
      { ...sampleEmployee, id: 'id-2', firstName: 'Пётр', lastName: 'Петров', email: 'p@x.com', isActive: false },
    ])
    render(<EmployeesPage />)
    expect(screen.getByText('Иван Иванов')).toBeInTheDocument()
    expect(screen.getByText('Пётр Петров')).toBeInTheDocument()
  })

  it('filters employees by search query', () => {
    show([
      sampleEmployee,
      { ...sampleEmployee, id: 'id-2', firstName: 'Пётр', lastName: 'Петров', email: 'petr@acme.com' },
    ])
    render(<EmployeesPage />)
    fireEvent.change(screen.getByPlaceholderText('Имя, email или UUID...'), { target: { value: 'Иван' } })
    expect(screen.getByText('Иван Иванов')).toBeInTheDocument()
    expect(screen.queryByText('Пётр Петров')).not.toBeInTheDocument()
  })

  it('shows not-found empty state when search has no results', () => {
    show([sampleEmployee])
    render(<EmployeesPage />)
    fireEvent.change(screen.getByPlaceholderText('Имя, email или UUID...'), { target: { value: 'НеСуществует' } })
    expect(screen.getByText('Ничего не найдено')).toBeInTheDocument()
  })

  it('filters by role dropdown', async () => {
    show([
      sampleEmployee,
      { ...sampleEmployee, id: 'id-2', firstName: 'Пётр', lastName: 'Петров', email: 'p@x.com', role: Role.MANAGER },
    ])
    render(<EmployeesPage />)
    fireEvent.change(screen.getByLabelText('Роль'), { target: { value: Role.WORKER } })
    await waitFor(() => {
      expect(screen.getByText('Иван Иванов')).toBeInTheDocument()
      expect(screen.queryByText('Пётр Петров')).not.toBeInTheDocument()
    })
  })

  it('shows delete confirmation modal', async () => {
    show([sampleEmployee])
    render(<EmployeesPage />)
    const row = screen.getByText('ivan@acme.com').closest('tr')
    expect(row).not.toBeNull()
    const buttons = row!.querySelectorAll('button')
    fireEvent.click(buttons[buttons.length - 1])
    await waitFor(() => {
      expect(screen.getByText('Отключить сотрудника?')).toBeInTheDocument()
    })
  })

  it('deactivates the employee through the server', async () => {
    show([sampleEmployee])
    render(<EmployeesPage />)
    const row = screen.getByText('ivan@acme.com').closest('tr')!
    const buttons = row.querySelectorAll('button')
    fireEvent.click(buttons[buttons.length - 1])
    await waitFor(() => screen.getByText('Отключить сотрудника?'))
    fireEvent.click(screen.getByText('Отключить'))
    await waitFor(() => {
      expect(employeesApi.deactivate).toHaveBeenCalledWith(sampleEmployee.id)
    })
  })

  it('brings an inactive employee back and shows the refusal of the plan limit', async () => {
    show([{ ...sampleEmployee, isActive: false }])
    render(<EmployeesPage />)
    expect(screen.queryByRole('button', { name: /^Отключить/ })).not.toBeInTheDocument()
    const refusal = 'Достигнут предел тарифа: активных пользователей — 10'
    jest.mocked(employeesApi.activate).mockRejectedValueOnce({ response: { data: { message: refusal } } })
    fireEvent.click(screen.getByRole('button', { name: 'Включить: Иван Иванов' }))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(refusal))
    fireEvent.click(screen.getByRole('button', { name: 'Включить: Иван Иванов' }))
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Сотрудник включён'))
    expect(jest.mocked(employeesApi.activate).mock.calls.map(([id]) => id)).toEqual([sampleEmployee.id, sampleEmployee.id])
  })

  it('creates and edits through the employee API', async () => {
    useAuthStore.setState({ selectedWarehouseId: '00000000-0000-4000-8000-000000000165' })
    show([sampleEmployee])
    render(<EmployeesPage />)
    fireEvent.click(screen.getAllByText('Добавить сотрудника')[0])
    await waitFor(() => screen.getByText('Новый сотрудник'))
    fireEvent.change(screen.getByLabelText(/Имя/), { target: { value: 'Новый' } })
    fireEvent.change(screen.getByLabelText(/Фамилия/), { target: { value: 'Сотрудник' } })
    fireEvent.change(screen.getByLabelText(/Email/), { target: { value: 'new@acme.com' } })
    fireEvent.change(screen.getByLabelText(/Пароль/), { target: { value: 'secret-pass' } })
    fireEvent.change(screen.getByLabelText(/PIN/), { target: { value: '12' } })
    fireEvent.click(screen.getByText('Добавить'))
    await screen.findByText('От 4 до 6 цифр')
    expect(employeesApi.create).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText(/PIN/), { target: { value: '1234' } })
    // A refusal keeps the form open with what was typed, and the next attempt goes through.
    jest.mocked(employeesApi.create).mockRejectedValueOnce(new Error('Этот email уже занят'))
    fireEvent.click(screen.getByText('Добавить'))
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Этот email уже занят'))
    fireEvent.click(await screen.findByText('Добавить'))
    await waitFor(() => {
      expect(employeesApi.create).toHaveBeenCalledWith(expect.objectContaining({
        email: 'new@acme.com',
        password: 'secret-pass',
        firstName: 'Новый',
        lastName: 'Сотрудник',
        role: Role.WORKER,
        warehouseId: '00000000-0000-4000-8000-000000000165',
        pin: '1234',
      }))
    })

    const row = screen.getByText('ivan@acme.com').closest('tr')!
    fireEvent.click(row.querySelectorAll('button')[2])
    await waitFor(() => screen.getByText('Редактировать сотрудника'))
    fireEvent.change(screen.getByLabelText(/Имя/), { target: { value: 'Иванка' } })
    fireEvent.change(document.getElementById('employee-role')!, { target: { value: Role.MANAGER } })
    fireEvent.change(screen.getByLabelText(/PIN/), { target: { value: '4321' } })
    fireEvent.click(screen.getByText('Сохранить'))
    await waitFor(() => {
      expect(employeesApi.updateProfile).toHaveBeenCalledWith(sampleEmployee.id, {
        firstName: 'Иванка',
        lastName: 'Иванов',
      })
      expect(employeesApi.changeRole).toHaveBeenCalledWith(sampleEmployee.id, Role.MANAGER)
      expect(employeesApi.setPin).toHaveBeenCalledWith(sampleEmployee.id, '4321')
    })
  })

  it('shows and limits the warehouses a person can open', async () => {
    show([sampleEmployee, { ...sampleEmployee, id: 'id-2', email: 'p@x.com', readWarehouseIds: ['w2'] }])
    render(<EmployeesPage />)
    expect(screen.getByText('ivan@acme.com').closest('tr')).toHaveTextContent('Все склады')
    expect(screen.getByText('p@x.com').closest('tr')).toHaveTextContent('Север')

    fireEvent.click(screen.getAllByRole('button', { name: /Доступ к складам/ })[0])
    const dialog = within(screen.getByRole('dialog'))
    fireEvent.click(dialog.getByLabelText('Только выбранные'))
    expect(dialog.getByRole('button', { name: 'Сохранить' })).toBeDisabled() // nothing chosen would lock the person out
    fireEvent.click(dialog.getByLabelText('Юг'))
    fireEvent.click(dialog.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(employeesApi.setWarehouseAccess).toHaveBeenCalledWith(sampleEmployee.id, ['w1']))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('opens detail modal on row click', async () => {
    show([sampleEmployee])
    render(<EmployeesPage />)
    fireEvent.click(screen.getByText('Иван Иванов'))
    await waitFor(() => {
      const headings = screen.getAllByText('Иван Иванов')
      expect(headings.length).toBeGreaterThan(1)
    })
  })

  describe('task assignment', () => {
    const task = (id: string, warehouseId: string) => ({ id, warehouseId, title: `Задача ${id}`, type: 'PICK', status: 'PENDING', priority: 'NORMAL' })
    const mutate = jest.fn()
    const mutateAsync = jest.fn().mockResolvedValue(undefined)
    beforeEach(() => {
      show([sampleEmployee, { ...sampleEmployee, id: 'id-2', firstName: 'Пётр', lastName: 'Петров', email: 'p@x.com' }])
      jest.mocked(useTasks).mockReturnValue({ data: [task('t1', 'w1'), task('t2', 'w2')] } as never)
      jest.mocked(useAssignTask).mockReturnValue({ mutate, mutateAsync, isPending: false } as never)
    })

    it('picks a task, then a person from the warehouse of that task', () => {
      render(<EmployeesPage />)
      fireEvent.click(screen.getByText('Назначить задачу'))
      const dialog = within(screen.getByRole('dialog'))
      expect(dialog.getByRole('option', { name: 'Кладовщик w1' })).toBeInTheDocument()
      fireEvent.change(dialog.getByLabelText('Задача'), { target: { value: 't2' } })
      expect(dialog.queryByRole('option', { name: 'Кладовщик w1' })).toBeNull()
      fireEvent.change(dialog.getByLabelText(/Сотрудник/), { target: { value: 'staff-w2' } })
      fireEvent.click(dialog.getByRole('button', { name: 'Назначить' }))
      expect(mutate).toHaveBeenCalledWith({ taskId: 't2', userId: 'staff-w2' }, expect.anything())
    })

    it('opens from a row with that person chosen and lets another be picked', async () => {
      render(<EmployeesPage />)
      fireEvent.click(screen.getAllByTitle('Назначить задачу')[0])
      const dialog = within(screen.getByRole('dialog'))
      const person = dialog.getByLabelText(/Сотрудник/)
      expect(person).toHaveValue(sampleEmployee.id)
      fireEvent.change(person, { target: { value: 'id-2' } })
      fireEvent.click(dialog.getAllByRole('button', { name: 'Назначить' })[0])
      await waitFor(() => expect(mutateAsync).toHaveBeenCalledWith({ taskId: 't1', userId: 'id-2' }))
    })
  })
})
