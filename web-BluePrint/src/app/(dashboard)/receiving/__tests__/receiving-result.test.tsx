import { render, screen } from '@testing-library/react'
import { ReceivingResult } from '../receiving-result'

describe('ReceivingResult', () => {
  it('shows the expected 10, received 8, gap 2, and placed 8 after a refresh', () => {
    const { unmount } = render(<ReceivingResult expected={10} received={8} placed={8} />)
    expect(screen.getByText('Ожидается').parentElement).toHaveTextContent('10')
    expect(screen.getByText('Принято').parentElement).toHaveTextContent('8')
    expect(screen.getByText('Расхождение').parentElement).toHaveTextContent('2')
    expect(screen.getByText('Размещено').parentElement).toHaveTextContent('8')
    unmount()
    render(<ReceivingResult expected={10} received={8} placed={8} />)
    expect(screen.getByText('Расхождение').parentElement).toHaveTextContent('2')
    expect(screen.getByText('Принято').parentElement).toHaveTextContent('8')
  })
})
