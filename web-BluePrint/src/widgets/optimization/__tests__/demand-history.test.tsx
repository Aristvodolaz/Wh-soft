import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { DemandImportReport, ForecastItem } from '@/features/optimization/api/use-demand'
import { DemandHistory } from '../demand-history'
import { StockForecast } from '../stock-forecast'

const empty = { rows: 0, products: 0, from: null, to: null }
const report: DemandImportReport = {
  saved: false, rows: 90, products: 1, from: '2026-09-26', to: '2026-12-24',
  errorCount: 60, errors: Array.from({ length: 50 }, (_, i) => ({ line: i + 2, message: 'Нет артикула' })),
  outlierCount: 1, outliers: [{ sku: 'S-1', day: '2026-11-14', quantity: 900, replacedBy: 30 }], gapDays: ['2026-11-20'],
}
const file = new File(['x'], 'd.csv')

describe('DemandHistory', () => {
  it('shows what is wrong with the file and stores it only after confirmation', async () => {
    const onImport = jest.fn().mockResolvedValue(report)
    render(<DemandHistory summary={empty} canEdit busy={false} onImport={onImport} onClear={jest.fn()} />)
    fireEvent.change(screen.getByLabelText('Файл истории спроса'), { target: { files: [file] } })
    expect(await screen.findByText('S-1, 14.11.2026: 900 → 30')).toBeInTheDocument()
    expect(screen.getByText('и ещё 50')).toBeInTheDocument()
    expect(screen.getByText('20.11.2026')).toBeInTheDocument()
    expect(onImport.mock.calls).toEqual([[file, true]])
    fireEvent.click(screen.getByRole('button', { name: 'Загрузить' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(onImport).toHaveBeenLastCalledWith(file, false)
  })

  it('does not offer to store a file without good lines, and hides editing from a reader', async () => {
    const onImport = jest.fn().mockResolvedValue({ ...report, ...empty })
    const { rerender } = render(<DemandHistory summary={empty} canEdit busy={false} onImport={onImport} onClear={jest.fn()} />)
    fireEvent.change(screen.getByLabelText('Файл истории спроса'), { target: { files: [file] } })
    expect(await screen.findByRole('button', { name: 'Загрузить' })).toBeDisabled()
    rerender(<DemandHistory summary={empty} canEdit={false} busy={false} onImport={onImport} onClear={jest.fn()} />)
    expect(screen.queryByRole('button', { name: /Загрузить CSV/ })).not.toBeInTheDocument()
  })

  it('says that there is no data after an old file and asks before deleting', () => {
    const onClear = jest.fn().mockResolvedValue(undefined)
    render(<DemandHistory summary={{ rows: 5, products: 1, from: '2020-01-01', to: '2020-01-05' }} canEdit busy={false} onImport={jest.fn()} onClear={onClear} />)
    expect(screen.getByText(/За следующие дни данных нет/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Удалить загруженное' }))
    expect(onClear).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Удалить' }))
    expect(onClear).toHaveBeenCalled()
  })
})

describe('StockForecast', () => {
  const item = (sku: string, over: Partial<ForecastItem>): ForecastItem => ({
    productId: sku, sku, name: 'Товар', availableQty: 25, pickQty: 5, reserveQty: 20, avgDailyDemand: 2, hoursToZeroConservative: 30,
    needsReplenishment: true, recommendedQty: 9, openReplenishTask: false,
    sourceCellCode: 'B-01', reason: 'Хватит на 30 ч', confidence: { level: 'MEDIUM', weeklyErrorPct: 25 }, ...over,
  })

  it('names each state in text and counts only what still needs a task', () => {
    render(
      <StockForecast
        items={[item('A', {}), item('B', { openReplenishTask: true }), item('C', { needsReplenishment: false, hoursToZeroConservative: null }), item('D', { avgDailyDemand: 0 }), item('E', { reserveQty: 0, sourceCellCode: null, confidence: null })]}
        canCreate creating={false} onCreate={jest.fn()}
      />,
    )
    expect(screen.getByRole('row', { name: /A · Товар 5 2 30 ч 9 .*Нужно пополнить B-01, всего в запасе 20 Хватит на 30 ч Средняя, ±25 % за неделю/ })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /B · .* 9 .*Задание создано/ })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /C · .*Больше 60 дней — .*Не нужно/ })).toBeInTheDocument()
    expect(screen.getByRole('row', { name: /E · .*Нет запаса на складе.*Мало данных/ })).toBeInTheDocument()
    expect(screen.queryByRole('row', { name: /D · / })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Создать пополнения (1)' })).toBeInTheDocument()
  })
})
