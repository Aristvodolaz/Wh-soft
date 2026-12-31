import React from 'react'
import { render, screen } from '@testing-library/react'
import { StatusIndicator } from '../status-indicator'

describe('StatusIndicator', () => {
  it('renders the status as text', () => {
    render(<StatusIndicator tone="warning">Low stock</StatusIndicator>)
    expect(screen.getByText('Low stock')).toBeInTheDocument()
  })

  it('hides the icon from assistive tech so the text is the label', () => {
    const { container } = render(<StatusIndicator tone="danger">Out</StatusIndicator>)
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  })

  it('applies the tone colour with a dark-theme variant', () => {
    const { container } = render(<StatusIndicator tone="success">OK</StatusIndicator>)
    expect(container.firstChild).toHaveClass('text-success-700', 'dark:text-success-400')
  })
})
