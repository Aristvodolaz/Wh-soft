import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { installRefreshInterceptor } from './interceptors'

function asResponse(config: InternalAxiosRequestConfig, status: number, data: unknown): AxiosResponse {
  return { data, status, statusText: String(status), headers: {}, config }
}

function httpError(config: InternalAxiosRequestConfig, status: number): AxiosError {
  const error = new AxiosError('request failed')
  error.config = config
  error.response = asResponse(config, status, {})
  return error
}

function header(config: InternalAxiosRequestConfig): string {
  const value = config.headers?.Authorization ?? config.headers?.authorization
  return typeof value === 'string' ? value : ''
}

describe('refresh interceptor', () => {
  function clients() {
    const client = axios.create()
    const refresh = axios.create()
    const saveTokens = jest.fn()
    const clearSession = jest.fn()
    installRefreshInterceptor(client, refresh, {
      readRefreshToken: () => 'old-refresh',
      saveTokens,
      clearSession,
    })
    return { client, refresh, saveTokens, clearSession }
  }

  it('turns 20 simultaneous 401 responses into one refresh', async () => {
    const { client, refresh, saveTokens } = clients()
    let refreshCalls = 0
    refresh.defaults.adapter = async (config) => {
      refreshCalls += 1
      return asResponse(config, 200, {
        success: true,
        data: { accessToken: 'new-access', refreshToken: 'new-refresh', role: 'WORKER', expiresIn: 3600 },
      })
    }
    client.defaults.adapter = async (config) => {
      if (header(config) === 'Bearer new-access') return asResponse(config, 200, { ok: true })
      throw httpError(config, 401)
    }

    const results = await Promise.all(Array.from({ length: 20 }, () => client.get('/items')))
    expect(refreshCalls).toBe(1)
    expect(saveTokens).toHaveBeenCalledTimes(1)
    expect(saveTokens).toHaveBeenCalledWith('new-access', 'new-refresh')
    expect(results).toHaveLength(20)
  })

  it('rejects every waiter when refresh fails', async () => {
    const { client, refresh, clearSession } = clients()
    refresh.defaults.adapter = async (config) => {
      throw httpError(config, 401)
    }
    client.defaults.adapter = async (config) => {
      throw httpError(config, 401)
    }

    const settled = await Promise.allSettled(Array.from({ length: 5 }, () => client.get('/items')))
    expect(settled.every((item) => item.status === 'rejected')).toBe(true)
    expect(clearSession).toHaveBeenCalledTimes(1)
  })

  it('does not refresh a failed login', async () => {
    const { client, refresh } = clients()
    let refreshCalls = 0
    refresh.defaults.adapter = async () => {
      refreshCalls += 1
      throw new Error('refresh should not run')
    }
    client.defaults.adapter = async (config) => {
      throw httpError(config, 401)
    }

    await expect(client.post('/auth/login', {})).rejects.toBeTruthy()
    expect(refreshCalls).toBe(0)
  })
})
