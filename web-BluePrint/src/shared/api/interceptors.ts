import axios, { type AxiosInstance, type InternalAxiosRequestConfig } from 'axios'
import { apiClient } from './client'
import { env } from '@/shared/config/env'
import { storage } from '@/shared/lib/storage'
import { useAuthStore } from '@/features/auth/store/auth-store'
import type { TokenResponse } from '@/entities/auth/types'

const AUTH_PATHS = ['/auth/login', '/auth/refresh', '/auth/mobile-pin', '/auth/logout']

export const refreshClient = axios.create({
  baseURL: env.apiUrl,
  headers: { 'Content-Type': 'application/json' },
  timeout: 15000,
})

type Waiter = { resolve: (token: string) => void; reject: (error: unknown) => void }

function isAuthPath(url?: string): boolean {
  if (!url) return false
  return AUTH_PATHS.some((path) => url.includes(path))
}

function unwrapTokenResponse(body: unknown): TokenResponse {
  if (body && typeof body === 'object' && 'data' in body) {
    const data = (body as { data?: TokenResponse }).data
    if (data && typeof data.accessToken === 'string' && typeof data.refreshToken === 'string') return data
  }
  return body as TokenResponse
}

interface RefreshHooks {
  readRefreshToken: () => string | null
  saveTokens: (accessToken: string, refreshToken: string) => void
  clearSession: () => void
  redirectToLogin?: () => void
}

/** Attach 401 refresh handling. The refresh client must not use this interceptor. */
export function installRefreshInterceptor(
  client: AxiosInstance,
  refresh: AxiosInstance,
  hooks: RefreshHooks,
): void {
  let isRefreshing = false
  let waiters: Waiter[] = []

  const settle = (error: unknown, token?: string) => {
    const pending = waiters
    waiters = []
    for (const waiter of pending) {
      if (token) waiter.resolve(token)
      else waiter.reject(error)
    }
  }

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
      const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean }
      if (
        error.response?.status !== 401 ||
        !originalRequest ||
        originalRequest._retry ||
        isAuthPath(originalRequest.url)
      ) {
        return Promise.reject(error)
      }

      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          waiters.push({
            resolve: (token: string) => {
              originalRequest.headers.Authorization = `Bearer ${token}`
              resolve(client(originalRequest))
            },
            reject,
          })
        })
      }

      originalRequest._retry = true
      isRefreshing = true
      try {
        const refreshToken = hooks.readRefreshToken()
        if (!refreshToken) throw new Error('No refresh token')
        const { data } = await refresh.post(
          '/auth/refresh',
          {},
          { headers: { Authorization: `Bearer ${refreshToken}` } },
        )
        const tokens = unwrapTokenResponse(data)
        hooks.saveTokens(tokens.accessToken, tokens.refreshToken)
        settle(null, tokens.accessToken)
        originalRequest.headers.Authorization = `Bearer ${tokens.accessToken}`
        return client(originalRequest)
      } catch (refreshError) {
        settle(refreshError)
        hooks.clearSession()
        hooks.redirectToLogin?.()
        return Promise.reject(refreshError)
      } finally {
        isRefreshing = false
      }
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

installRefreshInterceptor(apiClient, refreshClient, {
  readRefreshToken: () => storage.getRefreshToken(),
  saveTokens: (accessToken, refreshToken) => useAuthStore.getState().setTokens(accessToken, refreshToken),
  clearSession: () => useAuthStore.getState().logout(),
  redirectToLogin: () => {
    if (typeof window !== 'undefined') window.location.href = '/login'
  },
})

export { apiClient }
