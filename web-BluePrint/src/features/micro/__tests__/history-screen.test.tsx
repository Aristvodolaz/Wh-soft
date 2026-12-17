import { render, screen } from '@/__tests__/test-utils'
import type { MicroMovement } from '../api/micro-api'
import { HistoryScreen } from '../components/history-screen'

const movement: MicroMovement = {
  id: 'm1', type: 'OUTBOUND', quantity: -3, reason: 'Продажа', isOpeningBalance: false,
  createdAt: '2026-12-16T10:00:00.000Z', productId: 'p1', productName: 'Виджет', sku: 'P-1',
  performedBy: 'u1', performedByName: 'Анна',
}

jest.mock('../api/use-micro', () => ({
  useHistory: () => ({
    data: { pages: [{ items: [movement], nextCursor: null }] },
    isLoading: false, isError: false, refetch: jest.fn(),
    hasNextPage: false, fetchNextPage: jest.fn(), isFetchingNextPage: false,
  }),
}))

describe('HistoryScreen', () => {
  it('shows the responsible user and reason in both the narrow list and the wide table', () => {
    render(<HistoryScreen />)
    // Narrow layout (list) and wide layout (table) both render the same facts; CSS shows one.
    expect(screen.getAllByText(/Анна/)).toHaveLength(2)
    expect(screen.getAllByText('Продажа')).toHaveLength(2)
    expect(screen.getByRole('table')).toBeInTheDocument()
  })
})
