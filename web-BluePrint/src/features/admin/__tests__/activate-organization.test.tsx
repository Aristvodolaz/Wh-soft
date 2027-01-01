import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { OrganizationsScreen } from '../components/organizations-screen'
import { browserTimeZone } from '../lib/labels'

const activate = jest.fn().mockResolvedValue({})
const row = (id: string, name: string) => ({
  id, name, slug: id, operationalProfile: 'MICRO', industryProfile: 'RETAIL', subscriptionStatus: 'PENDING',
  effectiveSubscriptionStatus: 'PENDING', isActive: true, activatedAt: null, trialEndsAt: null, userCount: 0, timeZone: 'UTC',
})

jest.mock('../api/use-platform', () => ({
  useOrganizations: () => ({ data: { items: [row('o1', 'Первая'), row('o2', 'Вторая')], total: 2 }, isPending: false }),
  useActivateOrganization: () => ({ mutateAsync: activate, isPending: false }),
  useCreateOrganization: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useInviteAdministrator: () => ({ mutateAsync: jest.fn(), isPending: false }),
  useOrganizationHistory: () => ({ data: [] }),
  useSubscriptionAction: () => ({ mutateAsync: jest.fn(), isPending: false }),
}))

it('activates in the chosen zone, and the next organisation starts from the zone of the browser again', async () => {
  const me = { permissions: ['ORGANIZATIONS_ACTIVATE'] } as never
  render(<OrganizationsScreen me={me} />)
  const open = async (index: number) => {
    await userEvent.click(screen.getAllByRole('button', { name: 'Активировать' })[index])
    return within(screen.getByRole('dialog'))
  }
  const first = await open(0)
  await userEvent.selectOptions(first.getByLabelText('Часовой пояс клиента'), 'Asia/Vladivostok')
  await userEvent.click(first.getByRole('button', { name: 'Активировать' }))
  expect(activate).toHaveBeenCalledWith({ id: 'o1', timeZone: 'Asia/Vladivostok' })

  const second = await open(1)
  expect(second.getByLabelText('Часовой пояс клиента')).toHaveValue(browserTimeZone())
})
