import type { CellMapItem } from '@/entities/warehouse/types'

export interface ZoneOccupancy {
  active: number
  occupied: number
  /** Share of active cells holding stock, 0–100. Inactive cells are excluded. */
  pct: number
}

export function zoneOccupancy(cells: CellMapItem[]): Map<string, ZoneOccupancy> {
  const byZone = new Map<string, ZoneOccupancy>()
  for (const cell of cells) {
    if (cell.status === 'INACTIVE') continue
    const zone = byZone.get(cell.zoneId) ?? { active: 0, occupied: 0, pct: 0 }
    zone.active += 1
    if (cell.status === 'OCCUPIED') zone.occupied += 1
    byZone.set(cell.zoneId, zone)
  }
  for (const zone of byZone.values()) {
    zone.pct = Math.round((zone.occupied / zone.active) * 100)
  }
  return byZone
}
