import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { StockStatus } from '../stock-status'
import { LowStockIndicator } from '../low-stock-indicator'
import { StockDiscrepancyIndicator } from '../stock-discrepancy-indicator'
import { QuantityStepper } from '../quantity-stepper'

describe('StockStatus', () => {
  it('shows a text label, not colour alone', () => {
    render(<StockStatus state="low" />)
    expect(screen.getByText('Мало')).toBeInTheDocument()
  })

  it('uses inventory tokens for its colours in both themes', () => {
    const { container } = render(<StockStatus state="out" />)
    expect(container.firstChild).toHaveClass('text-[var(--ds-color-inventory-out-text)]', 'bg-[var(--ds-color-inventory-out-background)]')
  })

  it('hides the icon from assistive tech', () => {
    const { container } = render(<StockStatus state="available" />)
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  })

  it('uses tabular numerals', () => {
    const { container } = render(<StockStatus state="available" label="12" />)
    expect(container.firstChild).toHaveClass('tabular-nums')
  })
})

describe('LowStockIndicator', () => {
  it('shows out of stock at zero', () => {
    render(<LowStockIndicator quantity={0} threshold={5} />)
    expect(screen.getByText('Нет в наличии')).toBeInTheDocument()
  })

  it('shows low at or below threshold', () => {
    render(<LowStockIndicator quantity={5} threshold={5} />)
    expect(screen.getByText('Мало')).toBeInTheDocument()
  })

  it('renders nothing when stock is healthy', () => {
    const { container } = render(<LowStockIndicator quantity={6} threshold={5} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('StockDiscrepancyIndicator', () => {
  it('shows a positive signed difference', () => {
    render(<StockDiscrepancyIndicator expected={10} counted={13} />)
    expect(screen.getByText('Расхождение +3')).toBeInTheDocument()
  })

  it('shows a negative difference with a true minus sign', () => {
    render(<StockDiscrepancyIndicator expected={10} counted={8} />)
    expect(screen.getByText('Расхождение −2')).toBeInTheDocument()
  })

  it('says so when counts match', () => {
    render(<StockDiscrepancyIndicator expected={4} counted={4} />)
    expect(screen.getByText('Без расхождений')).toBeInTheDocument()
  })
})

describe('QuantityStepper', () => {
  it('calls onChange with the next value', () => {
    const onChange = jest.fn()
    render(<QuantityStepper value={3} onChange={onChange} label="Количество" />)
    fireEvent.click(screen.getByRole('button', { name: 'Увеличить: Количество' }))
    expect(onChange).toHaveBeenLastCalledWith(4)
    fireEvent.click(screen.getByRole('button', { name: 'Уменьшить: Количество' }))
    expect(onChange).toHaveBeenLastCalledWith(2)
  })

  it('disables decrease at the minimum and increase at the maximum', () => {
    const { rerender } = render(<QuantityStepper value={0} min={0} max={2} onChange={() => {}} label="Количество" />)
    expect(screen.getByRole('button', { name: 'Уменьшить: Количество' })).toBeDisabled()
    rerender(<QuantityStepper value={2} min={0} max={2} onChange={() => {}} label="Количество" />)
    expect(screen.getByRole('button', { name: 'Увеличить: Количество' })).toBeDisabled()
  })

  it('disables both buttons when disabled', () => {
    render(<QuantityStepper value={5} disabled onChange={() => {}} label="Количество" />)
    expect(screen.getByRole('button', { name: 'Увеличить: Количество' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Уменьшить: Количество' })).toBeDisabled()
  })
})
