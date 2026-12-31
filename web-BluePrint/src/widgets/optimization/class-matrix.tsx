'use client'

import { useState } from 'react'
import type { ClassifiedProduct } from '@/features/optimization/api/use-slotting'
import { cn } from '@/shared/lib/cn'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { Table } from '@/shared/ui/table'

const SHOWN = 100
const ZONE = { GOLD: 'Золотая', SILVER: 'Серебряная', BRONZE: 'Бронзовая' }
const ABC = { A: 'A — ходовые', B: 'B — средние', C: 'C — редкие' }
const XYZ = { X: 'X — ровный спрос', Y: 'Y — средний', Z: 'Z — неровный' }
const muted = 'text-sm text-[color:var(--ds-color-text-secondary)]'
const cellButton =
  'min-h-11 w-full rounded-md border px-3 py-2 text-lg font-semibold text-[color:var(--ds-color-text-primary)] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500'

const COLUMNS = [
  { key: 'sku', header: 'Товар' },
  { key: 'class', header: 'Класс', render: (c: ClassifiedProduct) => `${c.abc}${c.xyz}` },
  { key: 'reason', header: 'Почему такой класс', className: 'min-w-64' },
  { key: 'zone', header: 'Зона', render: (c: ClassifiedProduct) => (c.zone ? ZONE[c.zone] : 'Не участвует в плане') },
  {
    key: 'warnings',
    header: 'Замечания',
    className: 'min-w-64',
    render: (c: ClassifiedProduct) =>
      c.warnings.length ? c.warnings.map((w) => <p key={w.code}>{w.message}</p>) : 'Нет',
  },
]

/** Nine classes; a class opens its products with the reason, the zone and what is wrong with the place. */
export function ClassMatrix({ items }: { items: ClassifiedProduct[] }) {
  const [open, setOpen] = useState<string | null>(null)
  const count = (key: string) => items.filter((c) => `${c.abc}${c.xyz}` === key).length
  const warned = items.filter((c) => c.warnings.length > 0)
  const shown = open === 'warned' ? warned : items.filter((c) => `${c.abc}${c.xyz}` === open)
  const toggle = (key: string) => setOpen(open === key ? null : key)
  const look = (key: string) =>
    cn(cellButton, open === key ? 'border-primary-500 bg-primary-50 dark:bg-primary-950' : 'border-neutral-300 dark:border-neutral-600')

  return (
    <Card>
      <CardHeader>
        <h2 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">Классы товаров</h2>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className={muted}>Число товаров в каждом классе за 90 дней. Нажмите на число, чтобы увидеть товары и причину.</p>
        <div className="relative overflow-x-auto">
          <table className="w-full min-w-96 max-w-2xl table-fixed text-sm">
            <caption className="sr-only">Матрица классов</caption>
            <thead>
              <tr>
                <td className="p-1" />
                {Object.entries(XYZ).map(([key, name]) => (
                  <th key={key} scope="col" className={cn('p-1 font-medium', muted)}>{name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {Object.entries(ABC).map(([abc, name]) => (
                <tr key={abc}>
                  <th scope="row" className={cn('p-1 text-left font-medium', muted)}>{name}</th>
                  {Object.keys(XYZ).map((xyz) => (
                    <td key={xyz} className="p-1">
                      <button
                        type="button" className={look(abc + xyz)} aria-pressed={open === abc + xyz}
                        aria-label={`Класс ${abc}${xyz}: ${count(abc + xyz)}`} onClick={() => toggle(abc + xyz)}
                      >
                        {count(abc + xyz)}
                      </button>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {warned.length > 0 && (
          <button
            type="button" aria-pressed={open === 'warned'} onClick={() => toggle('warned')}
            className="min-h-11 text-sm font-medium text-primary-700 underline dark:text-primary-300"
          >
            {`Товары с замечаниями к месту: ${warned.length}`}
          </button>
        )}
        {open && (
          <>
            <Table
              caption="Товары класса" columns={COLUMNS} data={shown.slice(0, SHOWN)}
              keyExtractor={(c) => c.productId} emptyMessage="В этом классе товаров нет"
            />
            {shown.length > SHOWN && <p className={muted}>{`Показаны первые ${SHOWN} из ${shown.length}.`}</p>}
          </>
        )}
      </CardContent>
    </Card>
  )
}
