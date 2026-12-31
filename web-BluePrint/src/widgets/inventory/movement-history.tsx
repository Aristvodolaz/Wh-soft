'use client'

import { useMovements } from '@/features/inventory/api/use-inventory'
import { Card } from '@/shared/ui/card'
import { Badge } from '@/shared/ui/badge'
import { TableSkeleton } from '@/shared/ui/skeleton'
import { EmptyState } from '@/shared/ui/empty-state'
import { QueryError } from '@/shared/ui/query-error'
import { formatDateTime } from '@/shared/lib/format'
import { MovementType } from '@/entities/inventory/types'
import type { MovementRow as Movement } from '@/features/inventory/api/inventory-api'
import { ArrowRightLeft, PackagePlus, PackageMinus, RotateCcw, Trash2, SlidersHorizontal } from 'lucide-react'

const MOVEMENT_LABELS: Record<MovementType, string> = {
  [MovementType.INBOUND]: 'Приёмка',
  [MovementType.OUTBOUND]: 'Отгрузка',
  [MovementType.TRANSFER]: 'Перемещение',
  [MovementType.ADJUSTMENT]: 'Корректировка',
  [MovementType.RETURN]: 'Возврат',
  [MovementType.DAMAGED]: 'Брак',
  [MovementType.RECEIVE]: 'Приёмка',
  [MovementType.DISPATCH]: 'Отгрузка',
  [MovementType.WRITE_OFF]: 'Списание',
}

const MOVEMENT_ICONS: Record<MovementType, React.ReactNode> = {
  [MovementType.INBOUND]: <PackagePlus className="h-3.5 w-3.5" />,
  [MovementType.OUTBOUND]: <PackageMinus className="h-3.5 w-3.5" />,
  [MovementType.TRANSFER]: <ArrowRightLeft className="h-3.5 w-3.5" />,
  [MovementType.ADJUSTMENT]: <SlidersHorizontal className="h-3.5 w-3.5" />,
  [MovementType.RETURN]: <RotateCcw className="h-3.5 w-3.5" />,
  [MovementType.DAMAGED]: <Trash2 className="h-3.5 w-3.5" />,
  [MovementType.RECEIVE]: <PackagePlus className="h-3.5 w-3.5" />,
  [MovementType.DISPATCH]: <PackageMinus className="h-3.5 w-3.5" />,
  [MovementType.WRITE_OFF]: <Trash2 className="h-3.5 w-3.5" />,
}

const MOVEMENT_VARIANT: Record<MovementType, 'active' | 'pending' | 'in-progress' | 'completed' | 'cancelled' | 'failed' | 'draft'> = {
  [MovementType.INBOUND]: 'active',
  [MovementType.OUTBOUND]: 'completed',
  [MovementType.TRANSFER]: 'in-progress',
  [MovementType.ADJUSTMENT]: 'pending',
  [MovementType.RETURN]: 'draft',
  [MovementType.DAMAGED]: 'failed',
  [MovementType.RECEIVE]: 'active',
  [MovementType.DISPATCH]: 'completed',
  [MovementType.WRITE_OFF]: 'failed',
}

/** Signed only where the stock really grew or fell; a correction shows the stock before and after. */
export function movementQuantity(m: Pick<Movement, 'type' | 'quantity' | 'notes'>): string {
  const correction = /^before=(\d+);after=(\d+)/.exec(m.notes ?? '')
  if (correction) return `${correction[1]} → ${correction[2]}`
  if (m.type === MovementType.TRANSFER || m.type === MovementType.ADJUSTMENT) return String(m.quantity)
  const out = [MovementType.DISPATCH, MovementType.WRITE_OFF, MovementType.OUTBOUND, MovementType.DAMAGED].includes(m.type)
  return `${out ? '−' : '+'}${m.quantity}`
}

interface MovementHistoryProps {
  warehouseId: string
  inventoryItemId?: string
  limit?: number
  title?: string
}

export function MovementHistory({
  warehouseId,
  inventoryItemId,
  limit = 50,
  title = 'История движений',
}: MovementHistoryProps) {
  const query = useMovements(warehouseId, { inventoryItemId, limit })
  const { data: page, isLoading } = query
  const movements = page?.items

  return (
    <Card>
      <div className="px-4 py-3 border-b border-neutral-100 dark:border-neutral-700">
        <h3 className="text-sm font-semibold text-neutral-700 dark:text-neutral-200">{title}</h3>
      </div>

      {isLoading ? (
        <TableSkeleton rows={6} cols={4} />
      ) : query.isLoadingError ? (
        <QueryError query={query} />
      ) : !movements?.length ? (
        <EmptyState title="Движений нет" description="История операций с товарами появится здесь" />
      ) : (
        <div className="divide-y divide-neutral-50 dark:divide-neutral-700">
          {movements.map((m) => (
            <MovementRow key={m.id} movement={m} />
          ))}
        </div>
      )}
    </Card>
  )
}

function MovementRow({ movement: m }: { movement: Movement }) {
  return (
    <div className="flex items-center gap-3 px-4 py-2.5 hover:bg-neutral-50 dark:hover:bg-neutral-700/50 transition-colors">
      <Badge variant={MOVEMENT_VARIANT[m.type]} className="flex items-center gap-1 shrink-0">
        {MOVEMENT_ICONS[m.type]}
        {MOVEMENT_LABELS[m.type]}
      </Badge>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 text-sm text-neutral-700 dark:text-neutral-300">
          {m.fromCellCode && (
            <>
              <span className="font-mono text-xs bg-neutral-100 dark:bg-neutral-700 px-1.5 py-0.5 rounded">{m.fromCellCode}</span>
              <span className="text-neutral-400">→</span>
            </>
          )}
          {m.toCellCode && (
            <span className="font-mono text-xs bg-neutral-100 dark:bg-neutral-700 px-1.5 py-0.5 rounded">{m.toCellCode}</span>
          )}
          {!m.fromCellCode && !m.toCellCode && (
            <span className="text-neutral-400 text-xs">без ячейки</span>
          )}
        </div>
        {(m.productName || m.sku) && (
          <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5 truncate">
            {[m.productName, m.sku].filter(Boolean).join(' · ')}
          </p>
        )}
      </div>

      <div className="text-right shrink-0">
        <p className="text-sm font-medium text-neutral-800 dark:text-neutral-100">
          {movementQuantity(m)}
        </p>
        <p className="text-xs text-neutral-400">{formatDateTime(m.createdAt)}</p>
      </div>
    </div>
  )
}
