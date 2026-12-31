import axios, { type AxiosInstance, type InternalAxiosRequestConfig } from 'axios'
import { apiClient } from './client'
import { env } from '@/shared/config/env'
import { storage } from '@/shared/lib/storage'
import { useAuthStore } from '@/features/auth/store/auth-store'
import type { TokenResponse } from '@/entities/auth/types'

const AUTH_PATHS = ['/auth/login', '/auth/refresh', '/auth/mobile-pin', '/auth/logout', '/auth/invitations/accept']

/** How long an answer to a refresh may take, for the page that sent it and for the one loaded after it. */
const ANSWER_MS = 30_000

/** Refresh goes out with the HttpOnly cookie and the CSRF header the API requires in cookie mode. */
export const refreshClient = axios.create({
  baseURL: env.apiUrl,
  headers: { 'Content-Type': 'application/json', 'X-Client': 'web' },
  withCredentials: true,
  timeout: ANSWER_MS,
  // A reload must not drop the answer: the server has already replaced the cookie by then.
  adapter: ['fetch', 'xhr', 'http'],
  fetchOptions: { keepalive: true },
})

function isAuthPath(url?: string): boolean {
  if (!url) return false
  return AUTH_PATHS.some((path) => url.includes(path))
}

function unwrapAccessToken(body: unknown): string {
  const data = body && typeof body === 'object' && 'data' in body ? (body as { data?: unknown }).data : body
  const token = (data as Partial<TokenResponse> | undefined)?.accessToken
  if (typeof token !== 'string' || !token) throw new Error('Refresh response has no access token')
  return token
}

/** Coalesce concurrent calls into one in-flight promise (one refresh per tab at a time). */
export function singleFlight<T>(fn: () => Promise<T>): () => Promise<T> {
  let inflight: Promise<T> | null = null
  return () => {
    inflight ??= fn().finally(() => {
      inflight = null
    })
    return inflight
  }
}

type LockManagerLike = { request: <T>(name: string, cb: () => Promise<T>) => Promise<T> }

function webLocks(): LockManagerLike | null {
  if (typeof navigator === 'undefined') return null
  return (navigator as unknown as { locks?: LockManagerLike }).locks ?? null
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const RACE_PAUSES_MS = [300, 700, 1500]

/** Set by the server next to the refresh cookie, which scripts cannot read. Empty when the API is on another host. */
const cookieMark = () => /(?:^|; )wms_refresh_at=(\d+)/.exec(document.cookie)?.[1] ?? ''

async function waitForNewCookie(mark: string, until: number): Promise<void> {
  while (cookieMark() === mark && Date.now() < until) await sleep(100)
}

/** The refresh that has no answer yet: the cookie mark it left with and the time. It outlives a reload. */
const SENT_KEY = 'wms-refresh-sent'
const sent = {
  read: (): { mark: string; at: number } | null => {
    try {
      return JSON.parse(localStorage.getItem(SENT_KEY) ?? 'null')
    } catch {
      return null
    }
  },
  write: (mark: string | null) => {
    try {
      if (mark) localStorage.setItem(SENT_KEY, JSON.stringify({ mark, at: Date.now() }))
      else localStorage.removeItem(SENT_KEY)
    } catch {
      // Storage can be blocked: a reload in the middle of a refresh is then on its own.
    }
  },
}

/**
 * Exchange the refresh cookie for a new access token.
 * Tabs share one cookie, so two tabs refreshing at once would present the same token and one would lose
 * the rotation race. A Web Lock makes refreshes run one after another across tabs. A reload in the middle of a refresh
 * first waits for the answer still on its way: five seconds after the rotation the server takes the old token for a
 * stolen one and closes the session. A lost race waits for the winner's Set-Cookie and goes again. Where the mark is
 * not visible it only pauses; the pauses together must stay below REFRESH_RACE_GRACE_MS of the server.
 */
export async function postRefresh(client: AxiosInstance = refreshClient): Promise<string> {
  const call = async (attempt = 0): Promise<string> => {
    const before = sent.read()
    if (before) await waitForNewCookie(before.mark, before.at + ANSWER_MS)
    const mark = cookieMark()
    const deadline = Date.now() + ANSWER_MS
    sent.write(mark)
    try {
      const { data } = await client.post('/auth/refresh', {})
      sent.write(null)
      return unwrapAccessToken(data)
    } catch (error) {
      await sleep(0) // a page that is being left must not drop the record: it does not get past this line
      sent.write(null)
      const code = (error as { response?: { data?: { code?: string } } }).response?.data?.code
      if (code !== 'REFRESH_ROTATED' || attempt >= RACE_PAUSES_MS.length) throw error
      if (!mark) await sleep(RACE_PAUSES_MS[attempt])
      else {
        await waitForNewCookie(mark, deadline)
        if (cookieMark() === mark) throw error
      }
      return call(attempt + 1)
    }
  }
  const locks = webLocks()
  return locks ? locks.request('wms-auth-refresh', () => call()) : call()
}

/** The one refresh path of this tab: startup, 401 retry and cross-tab sign-in all go through it. */
export const refreshAccessToken = singleFlight(async () => {
  const token = await postRefresh()
  useAuthStore.getState().setTokens(token)
  return token
})

interface RefreshHooks {
  /** Returns a new access token or rejects. Must not go through `client`. */
  refresh: () => Promise<string>
  clearSession: () => void
  redirectToLogin?: () => void
  /** The server refuses everything until this administrator turns the second factor on. */
  redirectToSecurity?: () => void
}

/** Attach 401 refresh handling: one refresh for any number of parallel 401s, then one retry per request. */
export function installRefreshInterceptor(client: AxiosInstance, hooks: RefreshHooks): void {
  const refreshOnce = singleFlight(async () => {
    try {
      return await hooks.refresh()
    } catch (refreshError) {
      hooks.clearSession()
      hooks.redirectToLogin?.()
      throw refreshError
    }
  })

  client.interceptors.response.use(
    (response) => {
      const body = response.data
      if (
        body &&
        typeof body === 'object' &&
        'success' in body &&
        'data' in body &&
        typeof (body as { success: unknown }).success === 'boolean'
      ) {
        response.data = (body as { data: unknown }).data
      }
      return response
    },
    async (error) => {
      if (error.response?.data?.code === 'TWO_FACTOR_SETUP_REQUIRED') hooks.redirectToSecurity?.()
      const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean }
      if (
        error.response?.status !== 401 ||
        !originalRequest ||
        originalRequest._retry ||
        isAuthPath(originalRequest.url)
      ) {
        return Promise.reject(error)
      }
      originalRequest._retry = true
      const token = await refreshOnce()
      originalRequest.headers.Authorization = `Bearer ${token}`
      return client(originalRequest)
    },
  )
}

apiClient.interceptors.request.use((config) => {
  const token = storage.getAccessToken()
  if (token && !config.headers.Authorization) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

installRefreshInterceptor(apiClient, {
  refresh: refreshAccessToken,
  // This tab only: a failed refresh here must not sign out other tabs that may still be valid.
  clearSession: () => useAuthStore.getState().logout({ broadcast: false }),
  redirectToLogin: () => {
    if (typeof window !== 'undefined') window.location.href = '/login'
  },
  redirectToSecurity: () => {
    if (typeof window !== 'undefined' && window.location.pathname !== '/security') window.location.href = '/security'
  },
})

export { apiClient }
