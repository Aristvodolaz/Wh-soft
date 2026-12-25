import type { CellMapItem, Zone } from '@/entities/warehouse/types'

/** One storage slot on an integer lattice: x = aisle, z = along the aisle, y = level. Every slot is 1×1×1. */
export interface Slot {
  cell: CellMapItem
  x: number
  y: number
  z: number
  /** A higher shelf exists in this zone, so posts rise from this one. */
  posts: boolean
}

export interface SceneLabel {
  text: string
  x: number
  z: number
  kind: 'zone' | 'aisle'
}

export interface Scene {
  slots: Slot[]
  labels: SceneLabel[]
  width: number
  depth: number
  height: number
  /** Cells without a usable aisle/bay address, laid out as a plain grid on the floor. */
  unaddressed: number
}

export interface Camera {
  yaw: number
  pitch: number
}

const byNumber = new Intl.Collator('ru', { numeric: true })
const ranks = (values: string[]) =>
  new Map([...new Set(values)].sort(byNumber.compare).map((value, index) => [value, index]))

export const AISLE_STEP = 2
const ZONE_GAP = 3

function layoutZone(cells: CellMapItem[]) {
  const along = (c: CellMapItem) => `${c.bay}|${c.position ?? ''}`
  const addressed = cells.filter((c) => c.aisle && c.bay)
  const aisles = ranks(addressed.map((c) => c.aisle as string))
  const bays = ranks(addressed.map(along))
  const levels = ranks(addressed.map((c) => c.level ?? ''))
  const taken = new Set<string>()
  const slots: Slot[] = []
  const rest: CellMapItem[] = cells.filter((c) => !c.aisle || !c.bay)
  for (const cell of addressed) {
    const x = aisles.get(cell.aisle as string)! * AISLE_STEP
    const y = levels.get(cell.level ?? '')!
    const z = bays.get(along(cell))!
    const key = `${x}/${y}/${z}`
    // Two cells with one address must not hide each other.
    if (taken.has(key)) rest.push(cell)
    else {
      taken.add(key)
      slots.push({ cell, x, y, z, posts: y < levels.size - 1 })
    }
  }
  let width = aisles.size ? (aisles.size - 1) * AISLE_STEP + 1 : 0
  let depth = bays.size
  if (rest.length > 0) {
    const start = width ? width + 1 : 0
    const rows = Math.ceil(Math.sqrt(rest.length))
    rest.forEach((cell, i) => slots.push({ cell, x: start + Math.floor(i / rows), y: 0, z: i % rows, posts: false }))
    width = start + Math.ceil(rest.length / rows)
    depth = Math.max(depth, rows)
  }
  return { slots, aisles, width, depth, height: Math.max(levels.size, 1), unaddressed: rest.length }
}

/** A schematic layout from cell addresses, zones side by side. It is not a measured floor plan. */
export function buildScene(zones: Zone[], cells: CellMapItem[]): Scene {
  const byZone = new Map<string, CellMapItem[]>()
  for (const cell of cells) {
    const list = byZone.get(cell.zoneId)
    if (list) list.push(cell)
    else byZone.set(cell.zoneId, [cell])
  }
  const blocks = zones
    .filter((zone) => byZone.has(zone.id))
    .map((zone) => ({ zone, ...layoutZone(byZone.get(zone.id)!) }))
  const area = blocks.reduce((sum, b) => sum + (b.width + ZONE_GAP) * (b.depth + ZONE_GAP), 0)
  const rowWidth = Math.max(Math.sqrt(area), ...blocks.map((b) => b.width))

  const scene: Scene = { slots: [], labels: [], width: 0, depth: 0, height: 1, unaddressed: 0 }
  let x = 0
  let z = 0
  let rowDepth = 0
  for (const block of blocks) {
    if (x > 0 && x + block.width > rowWidth) {
      x = 0
      z += rowDepth + ZONE_GAP
      rowDepth = 0
    }
    for (const slot of block.slots) scene.slots.push({ ...slot, x: slot.x + x, z: slot.z + z })
    scene.labels.push({ text: block.zone.name, x: x + block.width / 2, z: z + block.depth + 1.4, kind: 'zone' })
    if (blocks.length === 1) {
      for (const [aisle, rank] of block.aisles) {
        scene.labels.push({ text: aisle, x: rank * AISLE_STEP + 0.5, z: -0.6, kind: 'aisle' })
      }
    }
    scene.width = Math.max(scene.width, x + block.width)
    scene.depth = Math.max(scene.depth, z + block.depth)
    scene.height = Math.max(scene.height, block.height)
    scene.unaddressed += block.unaddressed
    x += block.width + ZONE_GAP
    rowDepth = Math.max(rowDepth, block.depth)
  }
  return scene
}

/** Orthographic projection; screen y grows downwards and the viewer looks from above. */
export function project({ yaw, pitch }: Camera, x: number, y: number, z: number): [number, number] {
  const near = x * Math.sin(yaw) + z * Math.cos(yaw)
  return [x * Math.cos(yaw) - z * Math.sin(yaw), near * Math.sin(pitch) - y * Math.cos(pitch)]
}

/**
 * Far to near. Slots sit on a lattice, so a plane separates any two of them and comparing one axis at a
 * time is exact; sorting by centre depth would not be.
 */
export function drawOrder(slots: Slot[], { yaw }: Camera): Slot[] {
  const sx = Math.sin(yaw) >= 0 ? 1 : -1
  const sz = Math.cos(yaw) >= 0 ? 1 : -1
  return [...slots].sort((a, b) => a.y - b.y || (a.x - b.x) * sx || (a.z - b.z) * sz)
}

export type FillBand = 'low' | 'medium' | 'high' | 'full' | 'unknown' | 'empty' | 'inactive'

/** Same limits as the zone heatmap. */
export function fillBand(cell: CellMapItem): FillBand {
  if (cell.status === 'INACTIVE') return 'inactive'
  if (cell.status === 'EMPTY') return 'empty'
  if (cell.fillPct == null) return 'unknown'
  if (cell.fillPct >= 85) return 'full'
  if (cell.fillPct >= 70) return 'high'
  return cell.fillPct >= 40 ? 'medium' : 'low'
}

/** Drawn height of the goods, 0–1. Stock of unknown volume fills the slot; a trace of stock stays visible. */
export function goodsHeight(cell: CellMapItem): number {
  if (cell.totalQuantity <= 0) return 0
  return cell.fillPct == null ? 0.9 : Math.min(Math.max(cell.fillPct / 100, 0.08), 1) * 0.9
}
