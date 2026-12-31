import { screen, waitFor } from '@testing-library/react'
import { render } from '@/__tests__/test-utils'
import { microApi } from '../api/micro-api'
import { SubscriptionNotice } from '../components/micro-shell'

afterEach(() => jest.restoreAllMocks())
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000 - 60_000).toISOString()

it.each([
  [{ subscriptionStatus: 'ACTIVE', licenseEndsAt: inDays(5) }, 'Срок лицензии закончится через 5 дней'],
  [{ subscriptionStatus: 'TRIAL', trialEndsAt: inDays(2) }, 'Пробный период закончится через 2 дня'],
  [{ subscriptionStatus: 'READ_ONLY' }, 'Только чтение'],
])('the warehouse screens warn: %o', async (caps, text) => {
  jest.spyOn(microApi, 'capabilities').mockResolvedValue(caps as never)
  render(<SubscriptionNotice bannerOnly />)
  expect(await screen.findByRole('status')).toHaveTextContent(text)
})

it.each([{ subscriptionStatus: 'ACTIVE', licenseEndsAt: null }, { subscriptionStatus: 'TRIAL', trialEndsAt: inDays(20) }])(
  'says nothing while there is time: %o',
  async (caps) => {
    const load = jest.spyOn(microApi, 'capabilities').mockResolvedValue(caps as never)
    render(<SubscriptionNotice bannerOnly />)
    await waitFor(() => expect(load).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  },
)
