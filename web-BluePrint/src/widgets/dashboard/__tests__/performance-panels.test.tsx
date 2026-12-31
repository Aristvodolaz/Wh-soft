import { render, screen } from '@testing-library/react'
import type { Performance } from '@/entities/analytics/types'
import type { SlottingPlan } from '@/features/optimization/api/use-slotting'
import { AbcClasses, PerformancePanels } from '../performance-panels'

const none = { open: 0, completed: 0, avgMinutes: null, medianMinutes: null }
const data: Performance = {
  pickAccuracyPct: 99.99, pickedLines: 12_000, wrongLines: 1, pickTaskSuccessPct: 97.5, picksCompleted: 39, picksFailed: 1,
  shippedDay: 3, shippedMonth: 40, medianOrderHours: 0.5, avgOrderHours: 3, stockTurnover: null, staffLoadPct: 40,
  replenishment: { open: 2, completed: 7, avgMinutes: 12, medianMinutes: 9, onTimePct: 80 },
  slotting: { ...none, savedTravelM: 0 },
  loading: { ...none, avgVolumePct: null },
}
const plan = (over: Partial<SlottingPlan>) => ({ savedTravelM: 120, classified: [], ...over }) as SlottingPlan

describe('PerformancePanels', () => {
  it('shows the indicators and says when there is no data instead of zero', () => {
    render(<PerformancePanels data={data} failed={false} onRetry={jest.fn()} forecast={null} plan={plan({})} />)
    expect(screen.getByText('97.5%')).toBeInTheDocument()
    expect(screen.getByText('99.99%')).toBeInTheDocument() // not "100.0%": there was a mistake
    expect(screen.getByText('80.0%')).toBeInTheDocument()
    expect(screen.getByText('30 мин')).toBeInTheDocument()
    expect(screen.getByText('120 м')).toBeInTheDocument()
    expect(screen.getByText('Средний занятый объём кузова').nextSibling).toHaveTextContent('Нет данных')
    expect(screen.getByText('Товаров нужно пополнить').nextSibling).toHaveTextContent('Нет данных')
  })

  it('says "no data", not 100 %, when nothing was picked', () => {
    render(<PerformancePanels data={{ ...data, pickAccuracyPct: null }} failed={false} onRetry={jest.fn()} />)
    expect(screen.getByText('Точность комплектации').closest('div')!.parentElement).toHaveTextContent('Нет данных')
  })

  it('offers a retry when loading failed', () => {
    render(<PerformancePanels failed onRetry={jest.fn()} />)
    expect(screen.getByRole('button', { name: 'Повторить' })).toBeInTheDocument()
  })
})

describe('AbcClasses', () => {
  it('counts real classes and shows none without picks', () => {
    const { rerender } = render(
      <AbcClasses failed={false} plan={plan({ classified: [{ abc: 'A', picks: 5 }, { abc: 'C', picks: 0 }, { abc: 'C', picks: 0 }] })} />,
    )
    expect(screen.getByText(/Класс C/).nextSibling).toHaveTextContent('2')
    rerender(<AbcClasses failed={false} plan={plan({ classified: [{ abc: 'C', picks: 0 }] })} />)
    expect(screen.getByText(/Нет отборов/)).toBeInTheDocument()
  })
})
