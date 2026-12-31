import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Cell } from '@/entities/warehouse/types'
import { CellLimitsForm } from '../cell-limits-form'

const size = { lengthCm: 120, widthCm: 80, heightCm: 60 }
const cells = [
  { id: '1', code: 'A-01', ...size },
  { id: '2', code: 'A-02', ...size, maxWeight: 500 },
  { id: '3', code: 'B-01' },
] as Cell[]

function show() {
  const onSave = jest.fn().mockResolvedValue({ updated: 1 })
  const onClose = jest.fn()
  render(<CellLimitsForm zoneName="Зона" cells={cells} busy={false} onSave={onSave} onClose={onClose} />)
  return { onSave, onClose, save: () => fireEvent.click(screen.getByRole('button', { name: 'Сохранить' })) }
}
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('CellLimitsForm', () => {
  it('shows what the chosen cells have now', () => {
    show()
    expect(screen.getByText('размер не указан: 1')).toBeInTheDocument()
    type(/в коде которых есть/, 'A-')
    expect(screen.getByText(/Изменится ячеек: 2/)).toBeInTheDocument()
    expect(screen.getByText('120×80×60 см, до 500 кг: 1')).toBeInTheDocument()
    type(/в коде которых есть/, 'нет такой')
    expect(screen.getByRole('button', { name: 'Сохранить' })).toBeDisabled()
  })

  it('sends only what was typed, and asks for all three sizes', async () => {
    const { onSave, onClose, save } = show()
    save()
    expect(screen.getByRole('alert')).toHaveTextContent('Укажите размеры или предел')
    type(/Длина/, '100')
    save()
    expect(screen.getByRole('alert')).toHaveTextContent('все три размера')
    expect(onSave).not.toHaveBeenCalled()
    type(/Ширина/, '50.5')
    type(/Высота/, '40')
    save()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(onSave).toHaveBeenCalledWith({ lengthCm: 100, widthCm: 50.5, heightCm: 40, codeContains: undefined })
  })

  it('removes the limits only when asked', async () => {
    const { onSave, save } = show()
    fireEvent.click(screen.getByLabelText(/Убрать размеры/))
    type(/Предел веса/, '300')
    save()
    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(onSave.mock.calls[0][0]).toEqual({
      maxWeight: 300, maxVolume: null, lengthCm: null, widthCm: null, heightCm: null, codeContains: undefined,
    })
  })
})
