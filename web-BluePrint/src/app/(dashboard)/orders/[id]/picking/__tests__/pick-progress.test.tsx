import { render, screen } from '@testing-library/react'
import { PickProgress } from '../pick-progress'

describe('PickProgress', () => {
  it('shows the saved pick again after a reload', () => {
    const { unmount } = render(<PickProgress picked={3} total={5} />)
    expect(screen.getByText(/Собрано/)).toHaveTextContent('3')
    expect(screen.getByText(/Собрано/)).toHaveTextContent('5')
    unmount()
    render(<PickProgress picked={3} total={5} />)
    expect(screen.getByText(/Собрано/)).toHaveTextContent('3')
  })
})
