import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import { useQuery } from '@tanstack/react-query'
import { render } from '@/__tests__/test-utils'
import { StaleDataBanner } from '../stale-data-banner'

it('says that a re-read failed while old data is on the screen, and hides after a successful one', async () => {
  const load = jest.fn().mockResolvedValueOnce('old').mockRejectedValueOnce(new Error('429')).mockResolvedValue('new')
  let refetch: () => unknown = () => undefined
  function Screen() {
    const query = useQuery({ queryKey: ['x'], queryFn: load, retry: false })
    refetch = query.refetch
    return <p>{query.data}</p>
  }
  render(<><StaleDataBanner /><Screen /></>)
  await screen.findByText('old')
  expect(screen.queryByRole('status')).not.toBeInTheDocument()

  await act(async () => { await refetch() })
  expect(await screen.findByRole('status')).toHaveTextContent('Данные не обновились')
  expect(screen.getByText('old')).toBeInTheDocument()

  fireEvent.click(screen.getByRole('button', { name: 'Обновить' }))
  await screen.findByText('new')
  await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
})
