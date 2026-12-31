import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { installRefreshInterceptor, postRefresh, singleFlight } from './interceptors'

function asResponse(config: InternalAxiosRequestConfig, status: number, data: unknown): AxiosResponse {
  return { data, status, statusText: String(status), headers: {}, config }
}

function httpError(config: InternalAxiosRequestConfig, status: number, data: unknown = {}): AxiosError {
  const error = new AxiosError('request failed')
  error.config = config
  error.response = asResponse(config, status, data)
  return error
}

function header(config: InternalAxiosRequestConfig): string {
  const value = config.headers?.Authorization ?? config.headers?.authorization
  return typeof value === 'string' ? value : ''
}

describe('refresh interceptor', () => {
  function clients(refresh: () => Promise<string>) {
    const client = axios.create()
    const clearSession = jest.fn()
    installRefreshInterceptor(client, { refresh, clearSession })
    return { client, clearSession }
  }

  it('turns 20 simultaneous 401 responses into one refresh and retries each request once', async () => {
    let refreshCalls = 0
    const { client } = clients(async () => {
      refreshCalls += 1
      return 'new-access'
    })
    client.defaults.adapter = async (config) => {
      if (header(config) === 'Bearer new-access') return asResponse(config, 200, { ok: true })
      throw httpError(config, 401)
    }

    const results = await Promise.all(Array.from({ length: 20 }, () => client.get('/items')))
    expect(refreshCalls).toBe(1)
    expect(results).toHaveLength(20)
  })

  it('rejects every waiter and clears the session once when refresh fails', async () => {
    const { client, clearSession } = clients(async () => {
      throw new Error('refresh failed')
    })
    client.defaults.adapter = async (config) => {
      throw httpError(config, 401)
    }

    const settled = await Promise.allSettled(Array.from({ length: 5 }, () => client.get('/items')))
    expect(settled.every((item) => item.status === 'rejected')).toBe(true)
    expect(clearSession).toHaveBeenCalledTimes(1)
  })

  it('sends an administrator without the required second factor to the security page', async () => {
    const client = axios.create()
    const redirectToSecurity = jest.fn()
    installRefreshInterceptor(client, { refresh: jest.fn(), clearSession: jest.fn(), redirectToSecurity })
    const refuse = (code: string) => {
      client.defaults.adapter = async (config) => {
        const error = httpError(config, 403)
        error.response = asResponse(config, 403, { code })
        throw error
      }
      return client.get('/items').catch(() => undefined)
    }
    await refuse('FORBIDDEN')
    expect(redirectToSecurity).not.toHaveBeenCalled()
    await refuse('TWO_FACTOR_SETUP_REQUIRED')
    expect(redirectToSecurity).toHaveBeenCalledTimes(1)
  })

  it('does not refresh a failed login', async () => {
    const refresh = jest.fn(async () => 'x')
    const { client } = clients(refresh)
    client.defaults.adapter = async (config) => {
      throw httpError(config, 401)
    }

    await expect(client.post('/auth/login', {})).rejects.toBeTruthy()
    // an invitation that was used or expired is told on its own form, not by sending the person to /login
    await expect(client.post('/auth/invitations/accept', {})).rejects.toBeTruthy()
    expect(refresh).not.toHaveBeenCalled()
  })

  it('does not retry a request twice when the retried request is 401 again', async () => {
    const refresh = jest.fn(async () => 'new-access')
    const { client } = clients(refresh)
    let calls = 0
    client.defaults.adapter = async (config) => {
      calls += 1
      throw httpError(config, 401)
    }
    await expect(client.get('/items')).rejects.toBeTruthy()
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(calls).toBe(2)
  })
})

describe('postRefresh (cookie mode)', () => {
  it('sends no token from script: the cookie and X-Client: web go out, the access token comes back', async () => {
    const refresh = axios.create({ headers: { 'X-Client': 'web' }, withCredentials: true })
    let seen: InternalAxiosRequestConfig | undefined
    refresh.defaults.adapter = async (config) => {
      seen = config
      return asResponse(config, 200, { success: true, data: { accessToken: 'fresh', role: 'WORKER', expiresIn: 900 } })
    }
    await expect(postRefresh(refresh)).resolves.toBe('fresh')
    expect(seen?.withCredentials).toBe(true)
    expect(seen?.headers?.['X-Client']).toBe('web')
    expect(header(seen as InternalAxiosRequestConfig)).toBe('')
  })

  it('ends at once when the session is over, and gives up on a race before the server calls it reuse', async () => {
    jest.useFakeTimers()
    try {
      for (const [code, expected] of [['UNAUTHORIZED', 1], ['REFRESH_ROTATED', 4]] as const) {
        const refresh = axios.create()
        let calls = 0
        refresh.defaults.adapter = async (config) => {
          calls += 1
          throw httpError(config, 401, { code })
        }
        const failed = expect(postRefresh(refresh)).rejects.toThrow('request failed')
        await jest.advanceTimersByTimeAsync(4_000)
        await failed
        expect(calls).toBe(expected)
      }
    } finally {
      jest.useRealTimers()
    }
  })

  it('retries after a lost rotation race when Web Locks are unavailable', async () => {
    jest.useFakeTimers()
    try {
      const refresh = axios.create()
      let calls = 0
      refresh.defaults.adapter = async (config) => {
        calls += 1
        if (calls === 1) throw httpError(config, 401, { code: 'REFRESH_ROTATED' })
        return asResponse(config, 200, { data: { accessToken: 'winner' } })
      }
      const pending = postRefresh(refresh)
      await jest.advanceTimersByTimeAsync(300)
      await expect(pending).resolves.toBe('winner')
      expect(calls).toBe(2)
    } finally {
      jest.useRealTimers()
    }
  })

  it('serialises refreshes across tabs through a Web Lock when available', async () => {
    const request = jest.fn((_name: string, cb: () => Promise<string>) => cb())
    Object.defineProperty(navigator, 'locks', { value: { request }, configurable: true })
    try {
      const refresh = axios.create()
      refresh.defaults.adapter = async (config) => asResponse(config, 200, { accessToken: 'locked' })
      await expect(postRefresh(refresh)).resolves.toBe('locked')
      expect(request).toHaveBeenCalledWith('wms-auth-refresh', expect.any(Function))
    } finally {
      delete (navigator as unknown as { locks?: unknown }).locks
    }
  })
})

describe('postRefresh on a slow link', () => {
  const setMark = (value: string) => void (document.cookie = `wms_refresh_at=${value}; path=/`)
  const answer = (reply: (config: InternalAxiosRequestConfig, call: number) => AxiosResponse | Promise<AxiosResponse>) => {
    const client = axios.create()
    const adapter = jest.fn(async (config: InternalAxiosRequestConfig) => reply(config, adapter.mock.calls.length))
    client.defaults.adapter = adapter
    return { client, adapter }
  }
  const fresh = (config: InternalAxiosRequestConfig) => asResponse(config, 200, { data: { accessToken: 'fresh' } })

  beforeEach(() => {
    jest.useFakeTimers()
    localStorage.clear()
    setMark('1')
  })
  afterEach(() => {
    document.cookie = 'wms_refresh_at=; path=/; max-age=0'
    jest.useRealTimers()
  })

  it('after a reload waits for the answer still on its way instead of showing the old token', async () => {
    const left = answer(() => new Promise<never>(() => undefined)) // the page that is gone
    void postRefresh(left.client)
    await jest.advanceTimersByTimeAsync(0)
    expect(left.adapter).toHaveBeenCalledTimes(1)

    const { client, adapter } = answer(fresh)
    const pending = postRefresh(client)
    await jest.advanceTimersByTimeAsync(12_000)
    expect(adapter).not.toHaveBeenCalled()
    setMark('2')
    await jest.advanceTimersByTimeAsync(100)
    await expect(pending).resolves.toBe('fresh')
    expect(adapter).toHaveBeenCalledTimes(1)
  })

  it('goes on its own when that answer never comes, and then keeps no record', async () => {
    void postRefresh(answer(() => new Promise<never>(() => undefined)).client)
    const { client, adapter } = answer(fresh)
    const pending = postRefresh(client)
    await jest.advanceTimersByTimeAsync(30_000)
    await expect(pending).resolves.toBe('fresh')
    await postRefresh(client) // at once: the previous one was answered
    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('does not wait after a refresh that failed while the page stayed open', async () => {
    const { client, adapter } = answer((config, call) => {
      if (call === 1) throw new AxiosError('Network Error')
      return fresh(config)
    })
    const failed = expect(postRefresh(client)).rejects.toThrow('Network Error')
    await jest.advanceTimersByTimeAsync(0)
    await failed
    await expect(postRefresh(client)).resolves.toBe('fresh')
    expect(adapter).toHaveBeenCalledTimes(2)
  })

  it('a lost race waits for the new cookie, however late, and never shows the old token twice', async () => {
    const lost = (config: InternalAxiosRequestConfig, call: number) => {
      if (call === 1) throw httpError(config, 401, { code: 'REFRESH_ROTATED' })
      return fresh(config)
    }
    const won = answer(lost)
    const pending = postRefresh(won.client)
    await jest.advanceTimersByTimeAsync(9_000)
    expect(won.adapter).toHaveBeenCalledTimes(1)
    setMark('2')
    await jest.advanceTimersByTimeAsync(100)
    await expect(pending).resolves.toBe('fresh')

    const gone = answer(lost)
    const failed = expect(postRefresh(gone.client)).rejects.toThrow('request failed')
    await jest.advanceTimersByTimeAsync(31_000)
    await failed
    expect(gone.adapter).toHaveBeenCalledTimes(1)
  })
})

describe('singleFlight', () => {
  it('shares one in-flight promise and starts a new one after it settles', async () => {
    let calls = 0
    const run = singleFlight(async () => ++calls)
    const [a, b] = await Promise.all([run(), run()])
    expect([a, b]).toEqual([1, 1])
    await expect(run()).resolves.toBe(2)
  })
})
