import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { UserPayload, Role } from '@/entities/auth/types'
import { storage } from '@/shared/lib/storage'
import { postAuthEvent } from '@/shared/lib/auth-channel'
import { runOfflineLogout } from '@/shared/lib/offline/offline-logout'
import { useEmployeeStore } from '@/features/employees/store/employee-store'

type QueryCache = { clear: () => void }
let queryCache: QueryCache | null = null

/** Providers register the React Query client so logout can drop user data. */
export function registerAuthQueryClient(client: QueryCache): void {
  queryCache = client
}

interface AuthState {
  /** In memory only. The refresh token is an HttpOnly cookie this code never sees (R-02). */
  accessToken: string | null
  user: UserPayload | null
  selectedWarehouseId: string | null
  /** True once the startup silent refresh has finished, whatever its result. Layouts wait for it. */
  ready: boolean
}

interface AuthActions {
  setTokens: (accessToken: string) => void
  setUser: (user: UserPayload) => void
  setWarehouse: (warehouseId: string) => void
  markReady: () => void
  /** broadcast=false: sign out this tab only (another tab already signed out, or a refresh failed here). */
  logout: (options?: { broadcast?: boolean }) => void
  isAuthenticated: () => boolean
  hasRole: (role: Role) => boolean
}

type AuthStore = AuthState & AuthActions

// Decode JWT payload; supports base64url (standard for JWT) so atob does not fail on - _
function decodeJwt(token: string): UserPayload | null {
  try {
    const payload = token.split('.')[1]
    if (!payload) return null
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/')
    const pad = base64.length % 4
    const padded = pad ? base64 + '='.repeat(4 - pad) : base64
    const decoded = JSON.parse(atob(padded))
    return decoded as UserPayload
  } catch {
    return null
  }
}

export const useAuthStore = create<AuthStore>()(
  persist(
    (set, get) => ({
      // State
      accessToken: null,
      user: null,
      selectedWarehouseId: null,
      ready: false,

      // Actions
      setTokens: (accessToken) => {
        storage.setAccessToken(accessToken)
        const user = decodeJwt(accessToken)
        set({ accessToken, user })
        postAuthEvent({ type: 'session' })
      },

      markReady: () => set({ ready: true }),

      setUser: (user) => set({ user }),

      setWarehouse: (warehouseId) => set({ selectedWarehouseId: warehouseId }),

      logout: (options) => {
        runOfflineLogout()
        storage.clearTokens()
        useEmployeeStore.getState().clearEmployees()
        queryCache?.clear()
        set({ accessToken: null, user: null, selectedWarehouseId: null })
        if (options?.broadcast !== false) postAuthEvent({ type: 'logout' })
      },

      isAuthenticated: () => {
        const { accessToken } = get()
        if (!accessToken) return false
        const user = decodeJwt(accessToken)
        if (!user?.exp) return false
        return user.exp * 1000 > Date.now()
      },

      hasRole: (role) => {
        const { user } = get()
        return user?.role === role
      },
    }),
    {
      // Non-secret preferences only. A new key: the old 'wms-auth' held tokens and is deleted at startup.
      name: 'wms-prefs',
      partialize: (state) => ({ selectedWarehouseId: state.selectedWarehouseId }),
    }
  )
)
