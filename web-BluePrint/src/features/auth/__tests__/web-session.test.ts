import type { AuthEvent } from '@/shared/lib/auth-channel'

const handlers: Array<(e: AuthEvent) => void> = []
const posted: AuthEvent[] = []
jest.mock('@/shared/lib/auth-channel', () => ({
  postAuthEvent: (e: AuthEvent) => posted.push(e),
  onAuthEvent: (h: (e: AuthEvent) => void) => {
    handlers.push(h)
    return () => handlers.splice(handlers.indexOf(h), 1)
  },
}))

const refreshAccessToken = jest.fn<Promise<string>, []>()
jest.mock('@/shared/api/interceptors', () => ({ refreshAccessToken: () => refreshAccessToken() }))

import { useAuthStore } from '../store/auth-store'
import { resetWebSessionForTests, startWebSession } from '../session'
import { storage } from '@/shared/lib/storage'

function fakeJwt(exp = Math.floor(Date.now() / 1000) + 900): string {
  const payload = btoa(JSON.stringify({ sub: 'u-1', role: 'WAREHOUSE_ADMIN', tenantId: 't-1', exp }))
  return `h.${payload.replace(/=+$/, '')}.s`
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  resetWebSessionForTests()
  refreshAccessToken.mockReset()
  posted.length = 0
  localStorage.clear()
  sessionStorage.clear()
  useAuthStore.setState({ accessToken: null, user: null, ready: false, selectedWarehouseId: null })
  storage.clearTokens()
})

describe('web session storage (R-02)', () => {
  it('keeps tokens out of Web Storage: only the warehouse preference is persisted', () => {
    useAuthStore.getState().setTokens(fakeJwt())
    useAuthStore.getState().setWarehouse('wh-1')
    const dump = JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage })
    expect(dump).not.toContain('h.')
    expect(dump).not.toMatch(/accessToken|refreshToken/)
    expect(JSON.parse(localStorage.getItem('wms-prefs') ?? '{}').state).toEqual({ selectedWarehouseId: 'wh-1' })
    expect(storage.getAccessToken()).toMatch(/^h\./)
    expect(useAuthStore.getState().isAuthenticated()).toBe(true)
  })

  it('deletes tokens left by older builds once at startup', async () => {
    localStorage.setItem('wms_access_token', 'old-a')
    localStorage.setItem('wms_refresh_token', 'old-r')
    localStorage.setItem('wms-auth', '{"state":{"refreshToken":"old-r"}}')
    sessionStorage.setItem('wms_refresh_token', 'old-r')
    refreshAccessToken.mockRejectedValue(new Error('no cookie'))
    startWebSession()
    expect(localStorage.getItem('wms_access_token')).toBeNull()
    expect(localStorage.getItem('wms_refresh_token')).toBeNull()
    expect(localStorage.getItem('wms-auth')).toBeNull()
    expect(sessionStorage.getItem('wms_refresh_token')).toBeNull()
    await flush()
  })
})

describe('startWebSession', () => {
  it('signs in silently from the cookie on page load, then marks the session ready', async () => {
    refreshAccessToken.mockImplementation(async () => {
      const token = fakeJwt()
      useAuthStore.getState().setTokens(token)
      return token
    })
    startWebSession()
    expect(useAuthStore.getState().ready).toBe(false)
    await flush()
    expect(refreshAccessToken).toHaveBeenCalledTimes(1)
    expect(useAuthStore.getState().ready).toBe(true)
    expect(useAuthStore.getState().isAuthenticated()).toBe(true)
  })

  it('stays signed out but ready when there is no valid cookie', async () => {
    refreshAccessToken.mockRejectedValue(new Error('401'))
    startWebSession()
    await flush()
    expect(useAuthStore.getState().ready).toBe(true)
    expect(useAuthStore.getState().accessToken).toBeNull()
  })

  it('runs once per page load', async () => {
    refreshAccessToken.mockRejectedValue(new Error('401'))
    startWebSession()
    startWebSession()
    await flush()
    expect(refreshAccessToken).toHaveBeenCalledTimes(1)
  })
})

describe('cross-tab sync', () => {
  it('a sign-out in another tab signs this tab out without echoing the event', async () => {
    refreshAccessToken.mockRejectedValue(new Error('401'))
    startWebSession()
    await flush()
    useAuthStore.getState().setTokens(fakeJwt())
    posted.length = 0
    handlers.forEach((h) => h({ type: 'logout' }))
    expect(useAuthStore.getState().accessToken).toBeNull()
    expect(storage.getAccessToken()).toBeNull()
    expect(posted).toEqual([])
  })

  it('an explicit logout tells the other tabs', () => {
    useAuthStore.getState().setTokens(fakeJwt())
    posted.length = 0
    useAuthStore.getState().logout()
    expect(posted).toEqual([{ type: 'logout' }])
  })

  it('a renewed session in another tab makes a signed-out tab refresh; a signed-in tab ignores it', async () => {
    refreshAccessToken.mockRejectedValueOnce(new Error('401'))
    startWebSession()
    await flush()
    refreshAccessToken.mockResolvedValue('t')
    handlers.forEach((h) => h({ type: 'session' }))
    expect(refreshAccessToken).toHaveBeenCalledTimes(2)

    useAuthStore.getState().setTokens(fakeJwt())
    handlers.forEach((h) => h({ type: 'session' }))
    expect(refreshAccessToken).toHaveBeenCalledTimes(2)
  })
})
