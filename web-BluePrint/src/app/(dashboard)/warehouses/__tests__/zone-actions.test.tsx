import { fireEvent, screen, waitFor } from '@testing-library/react'
import toast from 'react-hot-toast'
import { render } from '@/__tests__/test-utils'
import { Role } from '@/entities/auth/types'
import type { Zone } from '@/entities/warehouse/types'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { warehouseApi } from '@/features/warehouses/api/warehouse-api'
import WarehousePage from '../[id]/page'

jest.mock('next/navigation', () => ({ useParams: () => ({ id: 'w1' }), usePathname: () => '/' }))
jest.mock('@/widgets/warehouse/warehouse-3d', () => ({ Warehouse3D: () => null }))

const zone = { id: 'z1', warehouseId: 'w1', name: 'Хранение', code: 'STO', type: 'STORAGE', isActive: true } as Zone

beforeEach(() => {
  jest.spyOn(warehouseApi, 'get').mockResolvedValue({ id: 'w1', name: 'Основной', code: 'MAIN', isActive: true } as never)
  jest.spyOn(warehouseApi, 'listZones').mockResolvedValue([zone])
  jest.spyOn(warehouseApi, 'listCellMap').mockResolvedValue([])
})
afterEach(() => jest.restoreAllMocks())
const signIn = (role: Role) => useAuthStore.setState({ user: { sub: 'u-1', role } as never })

it('changes the name and type, asks before deleting and shows the refusal', async () => {
  signIn(Role.WAREHOUSE_ADMIN)
  const update = jest.spyOn(warehouseApi, 'updateZone').mockResolvedValue(zone)
  const remove = jest.spyOn(warehouseApi, 'deleteZone').mockRejectedValue({ response: { data: { message: 'Зону нельзя удалить' } } })
  const error = jest.spyOn(toast, 'error')
  render(<WarehousePage />)

  fireEvent.click(await screen.findByRole('button', { name: 'Изменить зону: Хранение' }))
  fireEvent.change(screen.getByLabelText(/Название/), { target: { value: ' Холод ' } })
  fireEvent.change(screen.getByLabelText('Тип зоны'), { target: { value: 'COLD' } })
  fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
  await waitFor(() => expect(update.mock.calls[0]?.[0]).toEqual({ warehouseId: 'w1', zoneId: 'z1', name: 'Холод', type: 'COLD' }))

  fireEvent.click(await screen.findByRole('button', { name: 'Удалить зону: Хранение' }))
  expect(remove).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Удалить зону' }))
  await waitFor(() => expect(error).toHaveBeenCalledWith('Зону нельзя удалить'))
  expect(remove.mock.calls[0][0]).toEqual({ warehouseId: 'w1', zoneId: 'z1' })
})

it('a manager only looks', async () => {
  signIn(Role.MANAGER)
  render(<WarehousePage />)
  expect((await screen.findAllByText('Хранение')).length).toBeGreaterThan(0)
  expect(screen.queryByRole('button', { name: /зону/ })).not.toBeInTheDocument()
})
