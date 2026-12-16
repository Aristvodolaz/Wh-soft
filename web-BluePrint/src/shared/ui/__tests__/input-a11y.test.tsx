import React from 'react'
import { render, screen } from '@testing-library/react'
import { Input } from '../input'

describe('Input accessibility wiring', () => {
  it('marks the field invalid and links the error message', () => {
    render(<Input label="Quantity" error="Enter a number" />)
    const field = screen.getByLabelText('Quantity')
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(field.getAttribute('aria-describedby')).toBe(document.getElementById(field.getAttribute('aria-describedby')!)?.id)
    expect(screen.getByText('Enter a number')).toHaveAttribute('id', field.getAttribute('aria-describedby'))
  })

  it('links helper text when there is no error', () => {
    render(<Input label="SKU" helperText="Scan or type" />)
    const field = screen.getByLabelText('SKU')
    expect(field).not.toHaveAttribute('aria-invalid')
    expect(screen.getByText('Scan or type')).toHaveAttribute('id', field.getAttribute('aria-describedby'))
  })
})
