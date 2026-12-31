'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Minus, Plus, RotateCcw, RotateCw, Undo2, X } from 'lucide-react'
import type { CellMapItem, Zone } from '@/entities/warehouse/types'
import { Card, CardContent, CardHeader } from '@/shared/ui/card'
import { IconButton } from '@/shared/ui/icon-button'
import { Select } from '@/shared/ui/select'
import { AISLE_STEP, buildScene, drawOrder, fillBand, goodsHeight, project, type FillBand } from './warehouse-scene'

type Point = [number, number]

const BANDS: Array<{ band: FillBand; token: string; label: string }> = [
  { band: 'low', token: '--ds-color-action-primary-background', label: 'До 40%' },
  { band: 'medium', token: '--ds-color-status-success-text', label: '40–70%' },
  { band: 'high', token: '--ds-color-status-warning-text', label: '70–85%' },
  { band: 'full', token: '--ds-color-status-danger-text', label: 'От 85%' },
  { band: 'unknown', token: '--ds-color-text-muted', label: 'Занята, заполнение неизвестно' },
  { band: 'empty', token: '--ds-color-surface-default', label: 'Свободна' },
  { band: 'inactive', token: '--ds-color-action-disabled-background', label: 'Неактивна' },
]

const START = { yaw: 0.65, pitch: 0.6, zoom: 1 }
const MAX_ZOOM = 12
/** Pixels per slot from which shelves and posts are readable. */
const DETAIL_SCALE = 16
const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max)

function inside([px, py]: Point, polygon: Point[]): boolean {
  let hit = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]
    const [xj, yj] = polygon[j]
    if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) hit = !hit
  }
  return hit
}

function describeFill(cell: CellMapItem): string {
  if (cell.totalQuantity === 0) return cell.statusLabel
  const fill = cell.fillPct == null ? 'заполнение неизвестно' : `заполнена на ${cell.fillPct}%`
  return `${cell.statusLabel}, ${fill}. Товаров: ${cell.productCount}, единиц: ${cell.totalQuantity}`
}

interface Warehouse3DProps {
  zones: Zone[]
  cells: CellMapItem[]
}

/** Racks in 3D: the height and colour of the goods show how full each cell is. The cell map below is the text equivalent. */
export function Warehouse3D({ zones, cells }: Warehouse3DProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  // What was drawn last, near to far, so a click finds what the user sees.
  const hits = useRef<Array<{ id: string; faces: Point[][] }>>([])
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const [zoneId, setZoneId] = useState('')
  const [view, setView] = useState(START)
  const [selectedId, setSelectedId] = useState<string | null>(null)

  const shown = useMemo(() => (zoneId ? zones.filter((z) => z.id === zoneId) : zones), [zones, zoneId])
  const scene = useMemo(() => buildScene(shown, cells), [shown, cells])
  const selected = scene.slots.find((s) => s.cell.cellId === selectedId)
  const unknown = scene.slots.filter((s) => fillBand(s.cell) === 'unknown').length

  const draw = useCallback(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const { clientWidth: width, clientHeight: height } = canvas
    const ratio = window.devicePixelRatio || 1
    canvas.width = width * ratio
    canvas.height = height * ratio
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.clearRect(0, 0, width, height)

    const style = getComputedStyle(canvas)
    const token = (name: string) => style.getPropertyValue(name).trim()
    const colors = Object.fromEntries(BANDS.map((b) => [b.band, token(b.token)])) as Record<FillBand, string>
    const line = token('--ds-color-border-strong')
    const text = token('--ds-color-text-primary')

    // Fit the whole scene, then zoom towards the selected cell.
    let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity]
    const include = ([px, py]: Point, margin: number) => {
      left = Math.min(left, px - margin)
      right = Math.max(right, px + margin)
      top = Math.min(top, py - margin)
      bottom = Math.max(bottom, py + margin)
    }
    for (const s of scene.slots) include(project(view, s.x + 0.5, s.y + 0.5, s.z + 0.5), 0.8)
    for (const l of scene.labels) include(project(view, l.x, 0, l.z), 0.3)
    const scale = Math.min((width - 110) / (right - left), (height - 48) / (bottom - top), 64) * view.zoom
    let cx = (left + right) / 2
    let cy = (top + bottom) / 2
    if (selected) {
      const [tx, ty] = project(view, selected.x + 0.5, selected.y + 0.5, selected.z + 0.5)
      cx += (tx - cx) * (1 - 1 / view.zoom)
      cy += (ty - cy) * (1 - 1 / view.zoom)
    }
    // Same formula as project(), with the trigonometry done once per frame.
    const [sinYaw, cosYaw] = [Math.sin(view.yaw), Math.cos(view.yaw)]
    const [sinPitch, cosPitch] = [Math.sin(view.pitch), Math.cos(view.pitch)]
    const at = (x: number, y: number, z: number): Point => {
      const near = x * sinYaw + z * cosYaw
      return [
        (x * cosYaw - z * sinYaw - cx) * scale + width / 2,
        (near * sinPitch - y * cosPitch - cy) * scale + height / 2,
      ]
    }
    const trace = (points: Point[]) => {
      ctx.beginPath()
      points.forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)))
      ctx.closePath()
    }

    const nearX = Math.sin(view.yaw) >= 0 ? 1 : 0
    const nearZ = Math.cos(view.yaw) >= 0 ? 1 : 0
    const plate = (x: number, y: number, z: number, m: number): Point[] => [
      at(x + m, y, z + m), at(x + 1 - m, y, z + m), at(x + 1 - m, y, z + 1 - m), at(x + m, y, z + 1 - m),
    ]
    // From afar shelves and posts merge into a grey mass and cost most of the frame: show floor and goods only.
    const detailed = scale >= DETAIL_SCALE
    hits.current = []
    ctx.lineWidth = 1
    ctx.lineJoin = 'round'
    for (const { cell, x, y, z, posts: hasPosts } of drawOrder(scene.slots, view)) {
      const [mx, my] = at(x + 0.5, y + 0.5, z + 0.5)
      if (mx < -2 * scale || my < -2 * scale || mx > width + 2 * scale || my > height + 2 * scale) continue
      const band = fillBand(cell)
      const h = goodsHeight(cell)
      if (!detailed && y > 0 && h === 0) continue
      const shelf = plate(x, y, z, 0)
      trace(shelf)
      // Upper shelves are see-through, otherwise they hide the goods below.
      ctx.globalAlpha = y > 0 ? 0.25 : 1
      ctx.fillStyle = band === 'inactive' ? colors.inactive : colors.empty
      ctx.fill()
      ctx.globalAlpha = 1
      ctx.strokeStyle = line
      if (detailed) ctx.stroke()
      if (detailed && band === 'inactive') {
        ctx.beginPath()
        ctx.moveTo(...shelf[0])
        ctx.lineTo(...shelf[2])
        ctx.moveTo(...shelf[1])
        ctx.lineTo(...shelf[3])
        ctx.stroke()
      }
      // Rack posts; the far ones go under the goods, the near one is drawn over them.
      const posts: Point[][] = detailed && hasPosts ? [[0, 0], [1, 0], [1, 1], [0, 1]].map(([dx, dz]) => [at(x + dx, y, z + dz), at(x + dx, y + 1, z + dz)]) : []
      const post = ([from, to]: Point[]) => {
        ctx.beginPath()
        ctx.moveTo(...from)
        ctx.lineTo(...to)
        ctx.stroke()
      }
      posts.forEach(post)
      const faces: Point[][] = [shelf]

      if (h > 0) {
        const m = 0.1
        const fx = nearX ? x + 1 - m : x + m
        const fz = nearZ ? z + 1 - m : z + m
        const sideX = [at(fx, y, z + m), at(fx, y, z + 1 - m), at(fx, y + h, z + 1 - m), at(fx, y + h, z + m)]
        const sideZ = [at(x + m, y, fz), at(x + 1 - m, y, fz), at(x + 1 - m, y + h, fz), at(x + m, y + h, fz)]
        const lid = plate(x, y + h, z, m)
        // Shadow on two faces gives the volume; the hue stays the token's.
        for (const [face, shade] of [[sideX, 0.32], [sideZ, 0.16], [lid, 0]] as Array<[Point[], number]>) {
          trace(face)
          ctx.fillStyle = colors[band]
          ctx.fill()
          if (shade) {
            ctx.fillStyle = `rgb(0 0 0 / ${shade})`
            ctx.fill()
          }
        }
        faces.push(sideX, sideZ, lid)
        if (posts.length) post(posts[[0, 3, 1, 2][nearX * 2 + nearZ]])
      }
      hits.current.unshift({ id: cell.cellId, faces })
    }

    const marked = selected && hits.current.find((hit) => hit.id === selected.cell.cellId)
    if (marked) {
      ctx.strokeStyle = text
      ctx.lineWidth = 3
      for (const face of marked.faces) {
        trace(face)
        ctx.stroke()
      }
    }

    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineWidth = 4
    ctx.strokeStyle = token('--ds-color-surface-sunken')
    ctx.fillStyle = text
    // Neighbouring aisle names need room: skip some when the scene is small.
    const [ax, ay] = at(0, 0, 0)
    const [bx, by] = at(AISLE_STEP, 0, 0)
    const every = Math.ceil(30 / Math.max(Math.hypot(bx - ax, by - ay), 1))
    let aisle = 0
    for (const label of scene.labels) {
      if (label.kind === 'aisle' && aisle++ % every !== 0) continue
      ctx.font = `${label.kind === 'zone' ? 600 : 500} 13px ${style.fontFamily}`
      const [px, py] = at(label.x, 0, label.z)
      ctx.strokeText(label.text, px, py)
      ctx.fillText(label.text, px, py)
    }
  }, [scene, selected, view])

  useEffect(() => {
    const frame = requestAnimationFrame(draw)
    const resize = new ResizeObserver(draw)
    if (canvasRef.current) resize.observe(canvasRef.current)
    // The canvas does not inherit token changes, so a theme switch needs a redraw.
    const theme = new MutationObserver(draw)
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    return () => {
      cancelAnimationFrame(frame)
      resize.disconnect()
      theme.disconnect()
    }
  }, [draw])

  const turn = (yaw: number, pitch = 0) =>
    setView((v) => ({ ...v, yaw: v.yaw + yaw, pitch: clamp(v.pitch + pitch, 0.2, 1.4) }))
  const zoom = (factor: number) => setView((v) => ({ ...v, zoom: clamp(v.zoom * factor, 1, MAX_ZOOM) }))

  const pick = (clientX: number, clientY: number) => {
    const box = canvasRef.current!.getBoundingClientRect()
    const point: Point = [clientX - box.left, clientY - box.top]
    setSelectedId(hits.current.find((hit) => hit.faces.some((face) => inside(point, face)))?.id ?? null)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const actions: Record<string, () => void> = {
      ArrowLeft: () => turn(-0.15),
      ArrowRight: () => turn(0.15),
      ArrowUp: () => turn(0, 0.1),
      ArrowDown: () => turn(0, -0.1),
      '+': () => zoom(1.4),
      '=': () => zoom(1.4),
      '-': () => zoom(1 / 1.4),
    }
    if (!actions[e.key] || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    actions[e.key]()
  }

  if (cells.length === 0) return null

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h3 className="text-lg font-semibold text-[color:var(--ds-color-text-primary)]">Склад в 3D</h3>
          <p className="text-sm text-[color:var(--ds-color-text-secondary)]">
            Схема по адресам ячеек, не обмерный план. Высота груза показывает заполнение.
          </p>
        </div>
        <Select
          label="Показать"
          value={zoneId}
          onChange={(e) => {
            setZoneId(e.target.value)
            setSelectedId(null)
            setView(START)
          }}
        >
          <option value="">Весь склад</option>
          {zones.map((z) => (
            <option key={z.id} value={z.id}>{`${z.name} (${z.code})`}</option>
          ))}
        </Select>
      </CardHeader>
      <CardContent>
        <div className="relative">
          <canvas
            ref={canvasRef}
            role="img"
            tabIndex={0}
            aria-label={`3D-схема склада, ячеек: ${scene.slots.length}. Стрелки поворачивают, плюс и минус меняют масштаб. Те же данные текстом есть в карте ячеек ниже.`}
            className="block h-[28rem] w-full cursor-grab touch-pan-y rounded-md bg-[var(--ds-color-surface-sunken)] active:cursor-grabbing focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--ds-color-focus-ring)]"
            onKeyDown={onKeyDown}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId)
              drag.current = { x: e.clientX, y: e.clientY, moved: false }
            }}
            onPointerMove={(e) => {
              const from = drag.current
              if (!from) return
              const dx = e.clientX - from.x
              const dy = e.clientY - from.y
              if (!from.moved && Math.hypot(dx, dy) < 4) return
              drag.current = { x: e.clientX, y: e.clientY, moved: true }
              turn(-dx * 0.008, dy * 0.006)
            }}
            onPointerUp={(e) => {
              if (drag.current && !drag.current.moved) pick(e.clientX, e.clientY)
              drag.current = null
            }}
            onPointerCancel={() => {
              drag.current = null
            }}
          />
          <div className="absolute right-2 top-2 flex flex-col gap-1">
            <IconButton size="sm" variant="secondary" label="Приблизить" icon={<Plus className="h-4 w-4" />} onClick={() => zoom(1.4)} />
            <IconButton size="sm" variant="secondary" label="Отдалить" icon={<Minus className="h-4 w-4" />} onClick={() => zoom(1 / 1.4)} />
            <IconButton size="sm" variant="secondary" label="Повернуть влево" icon={<RotateCcw className="h-4 w-4" />} onClick={() => turn(-Math.PI / 8)} />
            <IconButton size="sm" variant="secondary" label="Повернуть вправо" icon={<RotateCw className="h-4 w-4" />} onClick={() => turn(Math.PI / 8)} />
            <IconButton size="sm" variant="secondary" label="Исходный вид" icon={<Undo2 className="h-4 w-4" />} onClick={() => setView(START)} />
          </div>
        </div>
        <p aria-live="polite" className="mt-3 min-h-5 text-sm text-[color:var(--ds-color-text-primary)]">
          {selected ? (
            <>
              <span className="font-mono font-semibold">{selected.cell.cellCode}</span>
              {`: ${describeFill(selected.cell)}`}
            </>
          ) : (
            'Нажмите на ячейку, чтобы увидеть её данные. Потяните схему, чтобы повернуть.'
          )}
        </p>
        <ul aria-label="Обозначения" className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[color:var(--ds-color-text-secondary)]">
          {BANDS.map((b) => (
            <li key={b.band} className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-3 w-3 rounded-sm border border-[color:var(--ds-color-border-strong)]"
                style={{ background: `var(${b.token})` }}
              >
                {b.band === 'inactive' && <X className="h-full w-full" />}
              </span>
              {b.label}
            </li>
          ))}
        </ul>
        {unknown > 0 && (
          <p className="mt-2 text-xs text-[color:var(--ds-color-text-secondary)]">
            {`Ячеек без процента: ${unknown}. Укажите предельный вес или объём ячейки и вес или объём товаров.`}
          </p>
        )}
        {scene.unaddressed > 0 && (
          <p className="mt-2 text-xs text-[color:var(--ds-color-text-secondary)]">
            {`Без отдельного адреса (ряд и секция): ${scene.unaddressed}. Они показаны сеткой на полу.`}
          </p>
        )}
      </CardContent>
    </Card>
  )
}
