import { microApi } from '@/features/micro/api/micro-api'
import { resolvePostLoginPath } from '../components/login-form'

jest.mock('@/features/micro/api/micro-api', () => ({
  microApi: { capabilities: jest.fn() },
}))
const capabilities = microApi.capabilities as jest.Mock

const caps = (operationalProfile: string) => ({
  operationalProfile, subscriptionStatus: 'TRIAL', trialEndsAt: null, readOnly: false, capabilities: [],
})

beforeEach(() => capabilities.mockReset())

describe('resolvePostLoginPath', () => {
  it('sends a MICRO tenant to /micro', async () => {
    capabilities.mockResolvedValue(caps('MICRO'))
    await expect(resolvePostLoginPath()).resolves.toBe('/micro')
  })

  it('keeps the dashboard for BUSINESS and WMS tenants', async () => {
    capabilities.mockResolvedValue(caps('WMS'))
    await expect(resolvePostLoginPath()).resolves.toBe('/dashboard')
    capabilities.mockResolvedValue(caps('BUSINESS'))
    await expect(resolvePostLoginPath()).resolves.toBe('/dashboard')
  })

  it('falls back to the dashboard when capabilities cannot be read', async () => {
    capabilities.mockRejectedValue(new Error('network'))
    await expect(resolvePostLoginPath()).resolves.toBe('/dashboard')
  })
})
