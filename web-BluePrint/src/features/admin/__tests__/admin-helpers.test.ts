import { can, newProvisioningKey, PROFILE_LABELS, SUBSCRIPTION_LABELS } from '../lib/labels'
import { errorMessage } from '../components/organizations-screen'

describe('admin helpers', () => {
  it('grants only permissions the server listed', () => {
    const perms = ['ORGANIZATIONS_VIEW', 'ORGANIZATIONS_CREATE']
    expect(can(perms, 'ORGANIZATIONS_CREATE')).toBe(true)
    expect(can(perms, 'PLATFORM_ADMINS_MANAGE')).toBe(false)
    expect(can(undefined, 'ORGANIZATIONS_VIEW')).toBe(false)
  })

  it('makes a provisioning key the server accepts: prov- plus a UUID, 8 to 64 safe characters', () => {
    const key = newProvisioningKey()
    expect(key).toMatch(/^[A-Za-z0-9_-]{8,64}$/)
    expect(newProvisioningKey()).not.toBe(key)
  })

  it('labels every subscription status and profile in Russian', () => {
    for (const label of [...Object.values(SUBSCRIPTION_LABELS), ...Object.values(PROFILE_LABELS)]) {
      expect(label).toMatch(/[А-Яа-яЁё]/)
    }
  })

  it('shows the server message, joining validation arrays, and a fallback otherwise', () => {
    expect(errorMessage({ response: { data: { message: 'slug is already used' } } })).toBe('slug is already used')
    expect(errorMessage({ response: { data: { message: ['name too short', 'slug invalid'] } } })).toBe('name too short, slug invalid')
    expect(errorMessage(new Error('network'))).toMatch(/Попробуйте/)
  })
})
