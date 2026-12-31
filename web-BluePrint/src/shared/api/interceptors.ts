import axios, { type AxiosInstance, type InternalAxiosRequestConfig } from 'axios'
import { apiClient } from './client'
import { env } from '@/shared/config/env'
import { storage } from '@/shared/lib/storage'
import { useAuthStore } from '@/features/auth/store/auth-store'
import type { TokenResponse } from '@/entities/auth/types'

const AUTH_PATHS = ['/auth/login', '/auth/refresh', '/auth/mobile-pin', '/auth/logout', '/auth/invitations/accept']

/** Refresh goes out with the HttpOnly cookie and the CSRF header the API requires in cookie mode. */
export const refreshClient = axios.create({
  baseURL: env.apiUrl,
  headers: { 'Content-Type': 'application/json', 'X-Client': 'web' },
  withCredentials: true,
  timeout: 15000,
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

/**
 * Exchange the refresh cookie for a new access token.
 * Tabs share one cookie, so two tabs refreshing at once would present the same token and one would lose
 * the rotation race. A Web Lock makes refreshes run one after another across tabs; without Web Locks,
 * one retry after the winner's Set-Cookie has landed covers the race (REFRESH_RACE_GRACE_MS on the server).
 */
export async function postRefresh(client: AxiosInstance = refreshClient): Promise<string> {
  const call = async () => unwrapAccessToken((await client.post('/auth/refresh', {})).data)
  const locks = webLocks()
  if (locks) return locks.request('wms-auth-refresh', call)
  try {
    return await call()
  } catch (error) {
    if ((error as { response?: { status?: number } }).response?.status !== 401) throw error
    await sleep(300)
    return call()
  }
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
