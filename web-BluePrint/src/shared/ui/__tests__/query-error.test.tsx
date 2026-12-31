import { render, screen } from '@testing-library/react'
import { QueryError } from '../query-error'

const refused = (data: object) => ({ error: { isAxiosError: true, response: { status: 403, data } }, refetch: jest.fn() })

it('a module outside the plan is named as such, not as a missing right of the person', () => {
  const { rerender } = render(<QueryError query={refused({ code: 'PLAN_MODULE_REQUIRED', message: 'Этот модуль не входит в тариф организации.' })} />)
  expect(screen.getByText('Этот модуль не входит в тариф организации.')).toBeInTheDocument()
  rerender(<QueryError query={refused({ code: 'FORBIDDEN', message: 'Forbidden resource' })} />)
  expect(screen.getByText('Нет доступа к этим данным.')).toBeInTheDocument()
})
