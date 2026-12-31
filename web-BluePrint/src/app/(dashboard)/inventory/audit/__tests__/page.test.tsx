import { fireEvent, screen, waitFor } from '@testing-library/react'
import toast from 'react-hot-toast'
import { render } from '@/__tests__/test-utils'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { inventoryApi } from '@/features/inventory/api/inventory-api'
import { useInventory } from '@/features/inventory/api/use-inventory'
import { useWarehouses } from '@/features/warehouses/api/use-warehouses'
import { ProductUnit, type InventoryItem } from '@/entities/inventory/types'
import { LIST_CAP } from '@/shared/lib/all-pages'
import InventoryAuditPage from '../page'

// The rule is the same at any cut; drawing 2000 rows in jsdom takes longer than the test may wait.
jest.mock('@/shared/lib/all-pages', () => ({ ...jest.requireActual('@/shared/lib/all-pages'), LIST_CAP: 20 }))
jest.mock('@/features/inventory/api/use-inventory', () => ({
  ...jest.requireActual('@/features/inventory/api/use-inventory'),
  useInventory: jest.fn(),
}))

jest.mock('@/features/inventory/api/inventory-api', () => ({
  inventoryApi: { adjust: jest.fn(), listInventory: jest.fn() },
}))

jest.mock('@/features/warehouses/api/use-warehouses', () => ({
  useWarehouses: jest.fn(),
}))

jest.mock('@/widgets/inventory/movement-history', () => ({
  MovementHistory: () => null,
}))

const item: InventoryItem = {
  id: 'item-1',
  tenantId: 'tenant-1',
  warehouseId: 'wh-1',
  productId: 'product-1',
  cellId: 'cell-1',
  quantity: 10,
  reservedQuantity: 0,
  availableQuantity: 10,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
  product: {
    id: 'product-1',
    tenantId: 'tenant-1',
    sku: 'SKU-1',
    name: 'Widget',
    unit: ProductUnit.PIECE,
    isActive: true,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  },
}

const conflict = {
  response: {
    status: 409,
    data: {
      success: false,
      statusCode: 409,
      code: 'CONFLICT',
      message: 'Stock changed since it was read',
    },
  },
}

beforeEach(() => {
  useAuthStore.setState({ selectedWarehouseId: 'wh-1' })
  jest.mocked(useInventory).mockReturnValue({
    data: [item],
    isLoading: false,
    refetch: jest.fn().mockResolvedValue({ data: [item] }),
  } as never)
  jest.mocked(useWarehouses).mockReturnValue({
    data: [
      { id: 'wh-1', name: 'Main' },
      { id: 'wh-2', name: 'Other' },
    ],
  } as never)
  jest.mocked(inventoryApi.adjust).mockReset()
  jest.mocked(toast.success).mockClear()
  jest.mocked(toast.error).mockClear()
})

describe('InventoryAuditPage input', () => {
  it('an emptied field is «not counted», never a write-off to zero', () => {
    render(<InventoryAuditPage />)
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '' } })
    expect(screen.getByText('Не считали')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Применить корректировки/ })).not.toBeInTheDocument()
  })

  it('changes nothing until the correction is confirmed', () => {
    render(<InventoryAuditPage />)
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '0' } })
    fireEvent.click(screen.getByRole('button', { name: /Применить корректировки/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Назад' }))
    expect(inventoryApi.adjust).not.toHaveBeenCalled()
  })
})

describe('InventoryAuditPage search', () => {
  const far = { ...item, id: 'far', cell: { code: 'Z-99' }, product: { ...item.product!, sku: 'FAR-1', name: 'Far' } } as InventoryItem
  const search = (text: string) => fireEvent.change(screen.getByRole('textbox'), { target: { value: text } })

  it('counts a row beyond the loaded list, keeps it when the search changes and retries on its new stock', async () => {
    const loaded = Array.from({ length: LIST_CAP }, (_, i) => ({ ...item, id: `i${i}` }))
    jest.mocked(useInventory).mockReturnValue({
      data: loaded,
      isLoading: false,
      refetch: jest.fn().mockResolvedValue({ data: loaded }),
    } as never)
    const list = jest.mocked(inventoryApi.listInventory).mockResolvedValue({ items: [far], nextCursor: null })
    jest.mocked(inventoryApi.adjust).mockRejectedValueOnce(conflict).mockResolvedValue({} as never)
    render(<InventoryAuditPage />)
    const apply = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Применить корректировки (1)' }))
      fireEvent.click(screen.getByRole('button', { name: 'Применить' }))
    }

    search('far-1')
    fireEvent.change(await screen.findByRole('spinbutton', { name: /Far/ }), { target: { value: '8' } })
    list.mockResolvedValue({ items: [], nextCursor: null })
    search('nothing')
    await screen.findByText('Ничего не найдено')

    list.mockResolvedValue({ items: [{ ...far, quantity: 9 }], nextCursor: null })
    apply()
    await waitFor(() => expect(inventoryApi.adjust).toHaveBeenCalledWith(expect.objectContaining({ inventoryItemId: 'far', expectedQuantity: 10, actualQuantity: 8 })))
    await waitFor(() => expect(list).toHaveBeenCalledWith('wh-1', { search: 'Z-99', limit: 100 }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Применить корректировки (1)' })).toBeEnabled())
    apply()
    await waitFor(() => expect(inventoryApi.adjust).toHaveBeenLastCalledWith(expect.objectContaining({ expectedQuantity: 9, actualQuantity: 8 })))
  }, 20_000)
})

describe('InventoryAuditPage conflict', () => {
  it('shows the version conflict on the row and does not mark it adjusted', async () => {
    jest.mocked(inventoryApi.adjust).mockRejectedValue(conflict)
    render(<InventoryAuditPage />)

    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '8' } })
    fireEvent.click(screen.getByRole('button', { name: /Применить корректировки/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }))

    const row = screen.getByText('SKU-1').closest('tr')
    await waitFor(() => {
      expect(row).toHaveTextContent('Stock changed since it was read')
    })
    expect(row).not.toHaveTextContent('Исправлено')
    expect(toast.success).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalled()
  })

  it('a refused count can be sent again against the new stock, and the entered number stays', async () => {
    jest.mocked(inventoryApi.adjust).mockRejectedValueOnce(conflict).mockResolvedValue({} as never)
    jest.mocked(useInventory).mockReturnValue({
      data: [item],
      isLoading: false,
      refetch: jest.fn().mockResolvedValue({ data: [{ ...item, quantity: 9 }] }),
    } as never)
    render(<InventoryAuditPage />)
    const apply = () => {
      fireEvent.click(screen.getByRole('button', { name: /Применить корректировки/ }))
      fireEvent.click(screen.getByRole('button', { name: 'Применить' }))
    }
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '8' } })
    apply()
    await screen.findByRole('alert')
    expect(screen.getByRole('spinbutton')).toHaveValue(8)
    apply()
    await waitFor(() => {
      expect(inventoryApi.adjust).toHaveBeenLastCalledWith(
        expect.objectContaining({ expectedQuantity: 9, actualQuantity: 8 }),
      )
    })
  })

  it('clears the conflict when the warehouse changes', async () => {
    jest.mocked(inventoryApi.adjust).mockRejectedValue(conflict)
    render(<InventoryAuditPage />)

    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '8' } })
    fireEvent.click(screen.getByRole('button', { name: /Применить корректировки/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Применить' }))
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Stock changed since it was read')
    })

    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'wh-2' } })
    await waitFor(() => {
      expect(screen.queryByText('Stock changed since it was read')).not.toBeInTheDocument()
    })
  })
})
