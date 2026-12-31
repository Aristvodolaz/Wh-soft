import { fireEvent, render, screen, within } from '@testing-library/react'
import type { CellMapItem, Zone } from '@/entities/warehouse/types'
import { CellMap } from '../cell-map'

const zone = (id: string) => ({ id, name: `Зона ${id}`, code: id }) as Zone
const LABEL = { OCCUPIED: 'Занята', EMPTY: 'Свободна', INACTIVE: 'Неактивна' }
const cell = (zoneId: string, code: string, status: CellMapItem['status'], quantity = 0): CellMapItem => ({
  cellId: code,
  cellCode: code,
  zoneId,
  zoneCode: zoneId,
  status,
  statusLabel: LABEL[status],
  itemCount: quantity ? 1 : 0,
  productCount: quantity ? 1 : 0,
  totalQuantity: quantity,
  aisle: null,
  bay: null,
  level: null,
  position: null,
  fillPct: null,
})
const tiles = () => within(screen.getByRole('list', { name: 'Ячейки зоны' })).getAllByRole('listitem')

describe('CellMap', () => {
  it('opens the first zone that has cells and names each status in text', () => {
    render(<CellMap zones={[zone('A'), zone('B')]} cells={[cell('B', 'B-1', 'OCCUPIED', 5), cell('B', 'B-2', 'EMPTY')]} />)
    expect(tiles().map((t) => t.textContent)).toEqual(['B-1ЗанятаТоваров: 1, единиц: 5', 'B-2Свободна'])
  })

  it('filters by zone and status, and shows stock left in an inactive cell', () => {
    render(
      <CellMap
        zones={[zone('A'), zone('B')]}
        cells={[cell('A', 'A-1', 'EMPTY'), cell('B', 'B-1', 'EMPTY'), cell('B', 'B-2', 'INACTIVE', 2)]}
      />,
    )
    fireEvent.change(screen.getByLabelText('Зона'), { target: { value: 'B' } })
    expect(tiles()).toHaveLength(2)
    fireEvent.change(screen.getByLabelText('Состояние'), { target: { value: 'INACTIVE' } })
    expect(tiles()[0]).toHaveTextContent('единиц: 2')
    fireEvent.change(screen.getByLabelText('Состояние'), { target: { value: 'OCCUPIED' } })
    expect(screen.getByText('Нет ячеек в этом состоянии')).toBeInTheDocument()
  })

  it('renders a large zone in portions', () => {
    render(<CellMap zones={[zone('A')]} cells={Array.from({ length: 350 }, (_, i) => cell('A', `A-${i}`, 'EMPTY'))} />)
    expect(tiles()).toHaveLength(300)
    fireEvent.click(screen.getByRole('button', { name: /осталось 50/ }))
    expect(tiles()).toHaveLength(350)
  })
})
