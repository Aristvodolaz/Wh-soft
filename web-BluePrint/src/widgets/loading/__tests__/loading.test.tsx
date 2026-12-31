import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { LoadingResult as Result, LoadStep } from '@/features/optimization/api/use-loading'
import { LoadingResult } from '../loading-result'
import { MeasureForm } from '../measure-form'
import { VehicleForm } from '../vehicle-form'

const step = (n: number, over: Partial<LoadStep> = {}): LoadStep => ({
  n, name: `Коробка ${n}`, sku: `B-${n}`, order: 'SO-1', stop: 1, weightKg: 10, x: 0, y: 0, z: 0,
  dx: 60, dy: 40, dz: 30, on: null, paint: n - 1, place: 'На пол, вплотную к левому борту', ...over,
})
const result: Result = {
  scheme: {
    vehicle: { name: 'Газель', plate: null, length: 400, width: 200, height: 200 },
    steps: [step(1), step(2, { z: 30, on: 1, place: 'На место № 1' })],
    volumePct: 12.4, payloadPct: 3, weightKg: 20, cog: { x: 40, y: 100 }, warnings: [],
  },
  unplaced: [], computeMs: 5, taskId: null, blockers: [], alternatives: { vehicles: [], orders: [] },
}
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(new RegExp(`^${label}`)), { target: { value } })

describe('LoadingResult', () => {
  it('walks through the boxes and sends the task to the chosen worker', () => {
    const onSend = jest.fn()
    render(<LoadingResult result={result} staff={[{ userId: 'u1', name: 'Анна' }]} busy={false} onSend={onSend} onTry={jest.fn()} />)
    expect(screen.getByText('На место № 1')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Предыдущее' }))
    expect(screen.getByText('Коробка 1')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Кузов со стороны дверей, загружено мест: 1 из 2' })).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('Кто грузит'), { target: { value: 'u1' } })
    fireEvent.click(screen.getByRole('button', { name: 'Отправить на ТСД' }))
    expect(onSend).toHaveBeenCalledWith({ assignedTo: 'u1', acceptWarnings: false })
  })

  it('asks to accept warnings and does not send a load that does not fit', () => {
    const scheme = { ...result.scheme, warnings: ['Задняя ось перегружена'] }
    const { rerender } = render(
      <LoadingResult result={{ ...result, scheme }} staff={[]} busy={false} onSend={jest.fn()} onTry={jest.fn()} />,
    )
    expect(screen.getByRole('button', { name: 'Отправить на ТСД' })).toBeDisabled()
    fireEvent.click(screen.getByLabelText('Грузить с этими предупреждениями'))
    expect(screen.getByRole('button', { name: 'Отправить на ТСД' })).toBeEnabled()
    const unplaced = [{ name: 'Диван', sku: 'D', order: 'SO-9', reason: 'NO_SPACE' }]
    const onTry = jest.fn()
    const blocked = {
      ...result,
      scheme,
      unplaced,
      blockers: ['Не помещается мест: 1'],
      alternatives: { vehicles: [{ id: 'v2', name: 'Фура', plate: 'А1' }], orders: [{ id: 'o9', orderNumber: 'SO-9' }] },
    }
    rerender(<LoadingResult result={blocked} staff={[]} busy={false} onSend={jest.fn()} onTry={onTry} />)
    expect(screen.getByText('Не помещается мест: 1')).toBeInTheDocument()
    expect(screen.getByText('Не вошёл груз заказов: SO-9')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Отправить на ТСД' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Грузить с этими предупреждениями')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Взять машину Фура, А1' }))
    fireEvent.click(screen.getByRole('button', { name: 'Убрать заказ SO-9' }))
    expect(onTry.mock.calls).toEqual([[{ vehicleId: 'v2' }], [{ withoutOrderId: 'o9' }]])
  })
})

describe('loading forms', () => {
  it('saves a vehicle, with axles only when they are checked', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined)
    const onClose = jest.fn()
    render(<VehicleForm busy={false} onSave={onSave} onClose={onClose} />)
    type('Название', 'Газель')
    type('Длина', '420')
    type('Ширина', '210')
    type('Высота', '210')
    type('Грузоподъёмность', '1500')
    fireEvent.click(screen.getByLabelText('Проверять нагрузку на оси'))
    type('Передняя ось', '-60')
    type('Задняя ось', '300')
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(onSave).toHaveBeenCalledWith({
      name: 'Газель', plate: undefined, length: 420, width: 210, height: 210, maxPayloadKg: 1500,
      axles: { frontAxleX: -60, rearAxleX: 300 },
    })
  })

  it('keeps the measure form open when saving fails', async () => {
    const onSave = jest.fn().mockRejectedValue(new Error('x'))
    const onClose = jest.fn()
    render(<MeasureForm products={[{ productId: 'p1', sku: 'S', name: 'Чай', weight: 2 }]} busy={false} onSave={onSave} onClose={onClose} />)
    type('Длина', '30')
    type('Ширина', '20')
    type('Высота', '10')
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить и рассчитать' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith([{ productId: 'p1', length: 30, width: 20, height: 10, weight: 2 }]))
    expect(onClose).not.toHaveBeenCalled()
  })
})
