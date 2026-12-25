'use client'

import { useMemo, useState } from 'react'
import { Ban, Package, Square } from 'lucide-react'
import type { CellMapItem, CellOccupancyStatus, Zone } from '@/entities/warehouse/types'
import { cn } from '@/shared/lib/cn'
import { Button } from '@/shared/ui/button'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { EmptyState } from '@/shared/ui/empty-state'
import { Select } from '@/shared/ui/select'

const PAGE = 300

const STATUS: Record<CellOccupancyStatus, { icon: typeof Package; tile: string }> = {
  OCCUPIED: {
    icon: Package,
    tile: 'border-transparent bg-[color:var(--ds-color-status-info-background)] text-[color:var(--ds-color-status-info-text)]',
  },
  EMPTY: {
    icon: Square,
    tile: 'border-[color:var(--ds-color-border-default)] bg-[color:var(--ds-color-surface-default)] text-[color:var(--ds-color-text-secondary)]',
  },
  INACTIVE: {
    icon: Ban,
    tile: 'border-dashed border-[color:var(--ds-color-border-strong)] bg-[color:var(--ds-color-surface-muted)] text-[color:var(--ds-color-text-secondary)]',
  },
}

const FILTERS: Array<{ value: CellOccupancyStatus; label: string }> = [
  { value: 'OCCUPIED', label: 'Занятые' },
  { value: 'EMPTY', label: 'Свободные' },
  { value: 'INACTIVE', label: 'Неактивные' },
]

interface CellMapProps {
  zones: Zone[]
  cells: CellMapItem[]
}

/** Every cell of one zone with its live stock. One zone at a time: a warehouse can hold many thousands. */
export function CellMap({ zones, cells }: CellMapProps) {
  const [pickedZone, setPickedZone] = useState('')
  const [status, setStatus] = useState<CellOccupancyStatus | ''>('')
  const [limit, setLimit] = useState(PAGE)

  const zoneId = pickedZone || (zones.find((z) => cells.some((c) => c.zoneId === z.id)) ?? zones[0])?.id
  const inZone = useMemo(() => cells.filter((c) => c.zoneId === zoneId), [cells, zoneId])
  const shown = status ? inZone.filter((c) => c.status === status) : inZone

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-end justify-between gap-4">
        <h3 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">Карта ячеек</h3>
        <div className="flex flex-wrap gap-3">
          <Select
            label="Зона"
            value={zoneId}
            onChange={(e) => {
              setPickedZone(e.target.value)
              setLimit(PAGE)
            }}
          >
            {zones.map((z) => (
              <option key={z.id} value={z.id}>{`${z.name} (${z.code})`}</option>
            ))}
          </Select>
          <Select
            label="Состояние"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as CellOccupancyStatus | '')
              setLimit(PAGE)
            }}
          >
            <option value="">{`Все (${inZone.length})`}</option>
            {FILTERS.map((f) => (
              <option key={f.value} value={f.value}>
                {`${f.label} (${inZone.filter((c) => c.status === f.value).length})`}
              </option>
            ))}
          </Select>
        </div>
      </CardHeader>
      <CardContent>
        {shown.length === 0 ? (
          <EmptyState title={status ? 'Нет ячеек в этом состоянии' : 'В зоне нет ячеек'} className="py-8" />
        ) : (
          <ul aria-label="Ячейки зоны" className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2">
            {shown.slice(0, limit).map((cell) => {
              const { icon: Icon, tile } = STATUS[cell.status]
              return (
                <li key={cell.cellId} className={cn('rounded-md border p-2', tile)}>
                  <div className="truncate font-mono text-sm font-semibold" title={cell.cellCode}>
                    {cell.cellCode}
                  </div>
                  <div className="mt-1 flex items-center gap-1 text-xs">
                    <Icon aria-hidden="true" className="h-3 w-3 shrink-0" />
                    {cell.statusLabel}
                  </div>
                  {cell.totalQuantity > 0 && (
                    <div className="mt-1 text-xs">{`Товаров: ${cell.productCount}, единиц: ${cell.totalQuantity}`}</div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {shown.length > limit && (
          <div className="mt-4 flex justify-center">
            <Button variant="secondary" size="sm" onClick={() => setLimit(limit + PAGE)}>
              {`Показать ещё (осталось ${shown.length - limit})`}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
