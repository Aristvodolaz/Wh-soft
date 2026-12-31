import type { CellMapItem } from '@/entities/warehouse/types'
import { zoneOccupancy } from '../zone-occupancy'

const cell = (zoneId: string, status: CellMapItem['status']): CellMapItem => ({
  cellId: `${zoneId}-${Math.random()}`,
  cellCode: 'X',
  zoneId,
  zoneCode: zoneId,
  status,
  statusLabel: status,
  itemCount: status === 'OCCUPIED' ? 1 : 0,
  productCount: status === 'OCCUPIED' ? 1 : 0,
  totalQuantity: status === 'OCCUPIED' ? 5 : 0,
})

describe('zoneOccupancy', () => {
  it('counts occupied share of active cells per zone, ignoring inactive cells', () => {
    const result = zoneOccupancy([
      cell('A', 'OCCUPIED'),
      cell('A', 'EMPTY'),
      cell('A', 'EMPTY'),
      cell('A', 'INACTIVE'),
      cell('B', 'OCCUPIED'),
    ])
    expect(result.get('A')).toEqual({ active: 3, occupied: 1, pct: 33 })
    expect(result.get('B')).toEqual({ active: 1, occupied: 1, pct: 100 })
  })

  it('omits a zone whose cells are all inactive, so no fake percentage is shown', () => {
    const result = zoneOccupancy([cell('C', 'INACTIVE')])
    expect(result.has('C')).toBe(false)
  })

  it('returns an empty map for no cells', () => {
    expect(zoneOccupancy([]).size).toBe(0)
  })
})
