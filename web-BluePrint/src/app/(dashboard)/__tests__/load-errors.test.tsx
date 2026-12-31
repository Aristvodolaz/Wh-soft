/** A failed load must show the error and «Повторить», never the empty state. Real hooks, failing server. */
import { AxiosError, type AxiosAdapter, type AxiosResponse } from 'axios'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { apiClient } from '@/shared/api/client'
import AnalyticsPage from '../analytics/page'
import DashboardPage from '../dashboard/page'
import EmployeesPage from '../employees/page'
import AuditPage from '../inventory/audit/page'
import CountsPage from '../inventory/counts/page'
import MovementsPage from '../inventory/movements/page'
import InventoryPage from '../inventory/page'
import ProductsPage from '../inventory/products/page'
import OrderPage from '../orders/[id]/page'
import PickingPage from '../orders/[id]/picking/page'
import OrdersPage from '../orders/page'
import ReceivingPage from '../receiving/page'
import MyTasksPage from '../tasks/my/page'
import TasksPage from '../tasks/page'
import WarehousePage from '../warehouses/[id]/page'
import WarehousesPage from '../warehouses/page'

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ id: 'id-1' }),
}))

// jsdom has no ResizeObserver; the charts need it.
global.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const original = apiClient.defaults.adapter
const fail = (status: number, data: object = {}): AxiosAdapter => (config) =>
  Promise.reject(
    new AxiosError('failed', undefined, config, null, {
      status, statusText: '', headers: {}, config, data,
    } as AxiosResponse),
  )

afterEach(() => {
  apiClient.defaults.adapter = original
})

const PAGES: Array<[string, React.ComponentType]> = [
  ['analytics', AnalyticsPage],
  ['dashboard', DashboardPage],
  ['employees', EmployeesPage],
  ['stock count', AuditPage],
  ['count sheets', CountsPage],
  ['movements', MovementsPage],
  ['stock', InventoryPage],
  ['products', ProductsPage],
  ['order', OrderPage],
  ['picking', PickingPage],
  ['orders', OrdersPage],
  ['receiving', ReceivingPage],
  ['my tasks', MyTasksPage],
  ['tasks', TasksPage],
  ['warehouse', WarehousePage],
  ['warehouses', WarehousesPage],
]

describe.each([['no warehouse chosen', null], ['a warehouse chosen', 'wh-1']])('%s', (_, warehouseId) => {
  beforeEach(() => useAuthStore.setState({ selectedWarehouseId: warehouseId }))

  it.each(PAGES)('%s shows the error, not an empty list', async (_name, Page) => {
    apiClient.defaults.adapter = fail(500)
    render(<Page />)
    expect((await screen.findAllByRole('button', { name: 'Повторить' })).length).toBeGreaterThan(0)
    expect(screen.queryByText(/^(Нет (складов|заказов|задач|остатков|товаров|сотрудников)|.* не найден)$/)).toBeNull()
    expect(screen.queryByText(/^0 /)).toBeNull()
  })
})

it('«Повторить» loads the list again', async () => {
  apiClient.defaults.adapter = fail(500)
  render(<WarehousesPage />)
  const retry = await screen.findByRole('button', { name: 'Повторить' })
  apiClient.defaults.adapter = async (config) => ({
    status: 200, statusText: '', headers: {}, config, data: { items: [], total: 0 },
  })
  fireEvent.click(retry)
  expect(await screen.findByText('Нет складов')).toBeInTheDocument()
  await waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
})

it('tells a refusal from a failure', async () => {
  apiClient.defaults.adapter = fail(403)
  render(<WarehousesPage />)
  expect(await screen.findByText('Нет доступа к этим данным.')).toBeInTheDocument()
})

it('says that the organization is paused, not that the role is wrong', async () => {
  apiClient.defaults.adapter = fail(403, { code: 'SUBSCRIPTION_SUSPENDED', message: 'Доступ для организации закрыт' })
  render(<WarehousesPage />)
  expect(await screen.findByText('Доступ для организации закрыт')).toBeInTheDocument()
})
