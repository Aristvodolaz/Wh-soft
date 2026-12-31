import { render, screen } from '@testing-library/react'
import { Role } from '@/entities/auth/types'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { OfficeOnly, RoleOnly } from '../office-only'

const signIn = (role: Role) => useAuthStore.setState({ user: { id: 'u-1', role } as never })
const section = <RoleOnly roles={[Role.SUPER_ADMIN]}>Ключи</RoleOnly>

it('shows a section only to the roles the server lets in', () => {
  signIn(Role.MANAGER)
  const { rerender } = render(section)
  expect(screen.queryByText('Ключи')).not.toBeInTheDocument()
  expect(screen.getByText('Раздел недоступен вашей роли')).toBeInTheDocument()

  signIn(Role.SUPER_ADMIN)
  rerender(section)
  expect(screen.getByText('Ключи')).toBeInTheDocument()
})

it('sends a worker to their tasks', () => {
  signIn(Role.WORKER)
  render(<OfficeOnly>Склад</OfficeOnly>)
  expect(screen.queryByText('Склад')).not.toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'Открыть мои задачи' })).toHaveAttribute('href', '/tasks/my')
})
