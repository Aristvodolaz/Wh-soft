import type { OrdersSummary } from '@/entities/analytics/types'
import { ordersByStatus } from '../orders-chart'

it('shows only the counts the server gave, in the order of the work', () => {
  const data = { total: 5, draft: 1, confirmed: 0, inPicking: 0, picked: 1, shipped: 3 } as OrdersSummary
  expect(ordersByStatus(data)).toEqual([
    { name: 'Черновик', count: 1 },
    { name: 'Собран', count: 1 },
    { name: 'Отгружен', count: 3 },
  ])
  expect(ordersByStatus(undefined)).toEqual([])
})
