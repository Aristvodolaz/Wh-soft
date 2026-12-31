import { fireEvent, render, screen } from '@testing-library/react'
import type { CellMapItem, Zone } from '@/entities/warehouse/types'
import { Warehouse3D } from '../warehouse-3d'
import { buildScene, drawOrder, fillBand, goodsHeight, project } from '../warehouse-scene'

const zone = (id: string) => ({ id, name: `Зона ${id}`, code: id }) as Zone
const cell = (id: string, over: Partial<CellMapItem> = {}): CellMapItem => ({
  cellId: id, cellCode: id, zoneId: 'A', zoneCode: 'A', status: 'EMPTY', statusLabel: 'Свободна',
  itemCount: 0, productCount: 0, totalQuantity: 0, aisle: null, bay: null, level: null, position: null, fillPct: 0, ...over,
})
const at = (id: string, aisle: string, bay: string, level: string) => cell(id, { aisle, bay, level })
const spots = (cells: CellMapItem[], zones = [zone('A')]) =>
  Object.fromEntries(buildScene(zones, cells).slots.map((s) => [s.cell.cellId, [s.x, s.y, s.z]]))

describe('warehouse scene', () => {
  it('places cells by aisle, bay and level in numeric order', () => {
    expect(spots([at('a', '10', '1', '1'), at('b', '2', '1', '1'), at('c', '2', '10', '2'), at('d', '2', '9', '1')])).toEqual({
      a: [2, 0, 0], b: [0, 0, 0], c: [0, 1, 2], d: [0, 0, 1],
    })
  })

  it('never puts two cells in one spot, whatever the addresses and zones', () => {
    const cells = [
      at('a', '1', '1', '1'), at('dup', '1', '1', '1'), cell('none'), cell('none2'),
      { ...at('b', '1', '1', '1'), zoneId: 'B' }, { ...cell('c'), zoneId: 'B' },
    ]
    const scene = buildScene([zone('A'), zone('B'), zone('EMPTY')], cells)
    expect(new Set(scene.slots.map((s) => `${s.x}/${s.y}/${s.z}`)).size).toBe(cells.length)
    expect(scene.unaddressed).toBe(4)
    expect(scene.labels.map((l) => l.text)).toEqual(['Зона A', 'Зона B'])
  })

  it('draws the nearer slot later from every side, and upper levels last', () => {
    const { slots } = buildScene([zone('A')], ['1', '2'].flatMap((a) => ['1', '2'].flatMap((b) => ['1', '2'].map((l) => at(a + b + l, a, b, l)))))
    for (const yaw of [0.6, 2.2, 3.8, 5.4]) {
      const camera = { yaw, pitch: 0.6 }
      const order = drawOrder(slots, camera)
      expect(order.slice(0, 4).every((s) => s.y === 0)).toBe(true)
      const down = order.slice(0, 4).map((s) => project(camera, s.x, 0, s.z)[1])
      expect(down[0]).toBe(Math.min(...down))
      expect(down[3]).toBe(Math.max(...down))
    }
  })

  it('shows unknown fill as unknown, never as a percentage', () => {
    const stock = (fillPct: number | null) => cell('s', { status: 'OCCUPIED', totalQuantity: 3, fillPct })
    expect([null, 10, 40, 70, 85, 130].map((p) => fillBand(stock(p)))).toEqual(['unknown', 'low', 'medium', 'high', 'full', 'full'])
    expect(goodsHeight(stock(130))).toBe(goodsHeight(stock(100)))
    expect(goodsHeight(stock(0))).toBeGreaterThan(0)
    expect(goodsHeight(cell('e'))).toBe(0)
  })
})

describe('Warehouse3D', () => {
  beforeAll(() => {
    global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as never
    HTMLCanvasElement.prototype.getContext = jest.fn(() => null) as never
  })

  it('names the scene, explains the colours in text and filters by zone', () => {
    render(<Warehouse3D zones={[zone('A'), zone('B')]} cells={[cell('a'), cell('b', { zoneId: 'B', status: 'OCCUPIED', totalQuantity: 1, fillPct: null })]} />)
    expect(screen.getByRole('img', { name: /ячеек: 2/ })).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Обозначения' })).toHaveTextContent('Занята, заполнение неизвестно')
    expect(screen.getByText(/Ячеек без процента: 1/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Показать'), { target: { value: 'A' } })
    expect(screen.getByRole('img', { name: /ячеек: 1/ })).toBeInTheDocument()
    expect(screen.queryByText(/Ячеек без процента/)).not.toBeInTheDocument()
  })
})
