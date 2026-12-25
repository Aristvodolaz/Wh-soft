import { fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { ZonesScreen } from '../components/zones-screen'
import { microApi } from '../api/micro-api'

jest.mock('jsbarcode', () => jest.fn())
jest.mock('../api/micro-api', () => ({
  microApi: {
    listZones: jest.fn(async () => ({
      items: [{ id: 'z1', code: 'X-1', name: 'Холодильник', products: 0, quantity: 0, racks: 1, cells: 1 }],
    })),
    listCells: jest.fn(async () => ({ items: [{ code: '01-01-01', rack: 1, level: 1, position: 1 }] })),
    addRacks: jest.fn(async () => ({ created: 24, firstCode: '02-01-01', lastCode: '03-03-04' })),
    createZone: jest.fn(),
  },
}))

it('counts the cells before creating them and shows the numbered ones', async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ZonesScreen />
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: 'Стеллажи и ячейки' }))
  expect(await screen.findByText('01-01-01')).toBeInTheDocument()

  fireEvent.change(screen.getByLabelText('Стеллажей'), { target: { value: '2' } })
  fireEvent.change(screen.getByLabelText('Ячеек на этаже'), { target: { value: '4' } })
  expect(screen.getByRole('status')).toHaveTextContent('Будет добавлено ячеек: 24')

  fireEvent.click(screen.getByRole('button', { name: 'Добавить стеллажи' }))
  await screen.findByRole('button', { name: 'Добавить стеллажи' })
  expect((microApi.addRacks as jest.Mock).mock.calls[0][0]).toEqual({ zoneId: 'z1', racks: 2, levels: 3, cellsPerLevel: 4 })

  fireEvent.change(screen.getByLabelText('Этажей'), { target: { value: '99' } })
  expect(screen.getByRole('button', { name: 'Добавить стеллажи' })).toBeDisabled()
})
