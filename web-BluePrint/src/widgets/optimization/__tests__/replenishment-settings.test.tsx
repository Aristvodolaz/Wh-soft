import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ForecastAccuracy as Report } from '@/features/optimization/api/use-demand'
import { ForecastAccuracy } from '../forecast-accuracy'
import { ReplenishmentSettings } from '../replenishment-settings'

const view = { autoEnabled: true, leadTimeHours: 24, safetyHours: 12, serverEnabled: true, intervalMinutes: 15 }

describe('ReplenishmentSettings', () => {
  it('says in words whether it works and who switched it off', () => {
    const props = { canEdit: false, saving: false, onSave: jest.fn() }
    const { rerender } = render(<ReplenishmentSettings settings={view} {...props} />)
    expect(screen.getByText('Включено')).toBeInTheDocument()
    expect(screen.getByText(/раньше чем через 36 ч/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Настроить' })).not.toBeInTheDocument()
    rerender(<ReplenishmentSettings settings={{ ...view, serverEnabled: false }} {...props} />)
    expect(screen.getByText('Выключено')).toBeInTheDocument()
    expect(screen.getByText(/администратор сервера/)).toBeInTheDocument()
    rerender(<ReplenishmentSettings settings={{ ...view, autoEnabled: false }} {...props} />)
    expect(screen.getByText(/Для этого склада выключено/)).toBeInTheDocument()
  })

  it('saves the switch and the hours', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined)
    render(<ReplenishmentSettings settings={view} canEdit saving={false} onSave={onSave} />)
    fireEvent.click(screen.getByRole('button', { name: 'Настроить' }))
    fireEvent.click(screen.getByLabelText('Создавать задания автоматически на этом складе'))
    fireEvent.change(screen.getByLabelText(/Время на пополнение/), { target: { value: '48' } })
    fireEvent.click(screen.getByRole('button', { name: 'Сохранить' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(onSave).toHaveBeenCalledWith({ autoEnabled: false, leadTimeHours: 48, safetyHours: 12 })
  })
})

describe('ForecastAccuracy', () => {
  const m = (error: number | null) => ({ depletionError: error, wapeWeek: error })
  const report = (model: number | null, mean28: number | null, windows = 4): Report => ({
    windows: Array(windows).fill({ testFrom: '2026-12-01', testTo: '2026-12-07' }),
    insufficientShare: 0.25,
    total: { depleted: 3, censored: 1, methods: { model: m(model), mean7: m(mean28), mean28: m(mean28) } },
  })
  const show = (r?: Report) => render(<ForecastAccuracy report={r} checking={false} failed={false} onCheck={jest.fn()} />)

  it('names the error, the target and a simple average that is better', () => {
    show(report(0.3, 0.2))
    expect(screen.getByText(/30 %, цель — до 11,4 %. Простое среднее ошибается на 20 % и пока точнее прогноза/)).toBeInTheDocument()
    expect(screen.getByText(/без достаточной истории: 25 %/)).toBeInTheDocument()
  })

  it('promises nothing without history or without emptied cells', () => {
    show(report(null, null, 0))
    expect(screen.getByText(/не меньше 97 дней/)).toBeInTheDocument()
    show(report(null, null))
    expect(screen.getByText(/сравнить не удалось/)).toBeInTheDocument()
  })
})
