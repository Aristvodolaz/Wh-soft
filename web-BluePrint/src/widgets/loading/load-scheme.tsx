'use client'

import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { LoadingScheme } from '@/features/optimization/api/use-loading'
import { Button } from '@/shared/ui/button'

/** Shift on the screen, right and up, for one centimetre of depth. */
const DEPTH = 0.35

type Box = { x: number; y: number; z: number; dx: number; dy: number; dz: number }

/** The vehicle as the worker sees it from the open doors: boxes already loaded and the one to load now. */
export function LoadScheme({ scheme }: { scheme: LoadingScheme }) {
  const total = scheme.steps.length
  const [n, setN] = useState(total)
  const { vehicle: v } = scheme
  const current = scheme.steps[n - 1]
  if (!current) return null

  const at = (x: number, y: number, z: number) => {
    const depth = (v.length - x) * DEPTH
    return `${y + depth},${v.height + v.length * DEPTH - z - depth}`
  }
  const door = (b: Box) => [at(b.x + b.dx, b.y, b.z), at(b.x + b.dx, b.y + b.dy, b.z), at(b.x + b.dx, b.y + b.dy, b.z + b.dz), at(b.x + b.dx, b.y, b.z + b.dz)].join(' ')
  const side = (b: Box) => [at(b.x, b.y + b.dy, b.z), at(b.x + b.dx, b.y + b.dy, b.z), at(b.x + b.dx, b.y + b.dy, b.z + b.dz), at(b.x, b.y + b.dy, b.z + b.dz)].join(' ')
  const lid = (b: Box) => [at(b.x, b.y, b.z + b.dz), at(b.x + b.dx, b.y, b.z + b.dz), at(b.x + b.dx, b.y + b.dy, b.z + b.dz), at(b.x, b.y + b.dy, b.z + b.dz)].join(' ')
  const body = { x: 0, y: 0, z: 0, dx: v.length, dy: v.width, dz: v.height }
  const width = v.width + v.length * DEPTH
  const height = v.height + v.length * DEPTH
  const shown = scheme.steps.slice(0, n).sort((a, b) => a.paint - b.paint)

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <svg
        viewBox={`-4 -4 ${width + 8} ${height + 8}`}
        role="img"
        aria-label={`Кузов со стороны дверей, загружено мест: ${n} из ${total}`}
        className="max-h-96 w-full"
        strokeLinejoin="round"
        stroke="var(--ds-color-border-strong)"
      >
        <polygon points={lid({ ...body, dz: 0 })} fill="var(--ds-color-surface-sunken)" vectorEffect="non-scaling-stroke" />
        <polygon points={door({ ...body, dx: 0 })} fill="none" vectorEffect="non-scaling-stroke" />
        {shown.map((b) => (
          <g key={b.n} fill={b === current ? 'var(--ds-color-action-primary-background)' : 'var(--ds-color-surface-default)'}>
            {[door(b), side(b), lid(b)].map((points, face) => (
              <g key={face}>
                <polygon points={points} vectorEffect="non-scaling-stroke" />
                {face < 2 && <polygon points={points} stroke="none" style={{ fill: 'currentColor', opacity: face ? 0.18 : 0.08 }} />}
              </g>
            ))}
          </g>
        ))}
        <polygon points={door(body)} fill="none" strokeDasharray="6 4" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="space-y-4 text-[color:var(--ds-color-text-primary)]">
        <div aria-live="polite" className="space-y-1">
          <p className="text-sm text-[color:var(--ds-color-text-secondary)]">{`Место ${n} из ${total}, точка маршрута ${current.stop}`}</p>
          <p className="text-lg font-semibold">{current.name}</p>
          <p className="text-sm">{`${current.sku}, заказ ${current.order}, ${current.weightKg.toLocaleString('ru-RU')} кг`}</p>
          <p className="font-medium">{current.place}</p>
          <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
            {`Вдоль кузова ${Math.round(current.dx)} см, поперёк ${Math.round(current.dy)} см, высота ${Math.round(current.dz)} см`}
          </p>
        </div>
        <input
          type="range"
          min={1}
          max={total}
          value={n}
          onChange={(e) => setN(Number(e.target.value))}
          aria-label="Место по порядку погрузки"
          className="w-full"
        />
        <div className="flex gap-2">
          <Button variant="secondary" disabled={n === 1} onClick={() => setN(n - 1)}>
            <ChevronLeft aria-hidden className="h-4 w-4" /> Предыдущее
          </Button>
          <Button variant="secondary" disabled={n === total} onClick={() => setN(n + 1)}>
            Следующее <ChevronRight aria-hidden className="h-4 w-4" />
          </Button>
        </div>
      </div>
    </div>
  )
}
