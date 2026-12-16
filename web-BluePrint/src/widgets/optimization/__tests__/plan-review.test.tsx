import { render, screen } from '@testing-library/react'
import { PlanReview } from '../plan-review'

describe('PlanReview', () => {
  it('shows the measured error and does not claim savings', () => {
    render(
      <PlanReview
        samples={2}
        meanAbsoluteError={2.5}
        note="measured error only; no savings claimed"
      />,
    )
    expect(screen.getByRole('region', { name: 'Рекомендации' })).toBeInTheDocument()
    expect(screen.getByText('Измеренная ошибка')).toBeInTheDocument()
    expect(screen.getByText('2.5')).toBeInTheDocument()
    expect(screen.getByText('Наблюдений: 2')).toBeInTheDocument()
    expect(screen.getByText('measured error only; no savings claimed')).toBeInTheDocument()
    expect(screen.queryByText(/экономи/i)).not.toBeInTheDocument()
  })
})
