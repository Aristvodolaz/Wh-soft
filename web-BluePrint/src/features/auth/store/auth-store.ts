import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { UserPayload, Role } from '@/entities/auth/types'
import { storage } from '@/shared/lib/storage'
import { runOfflineLogout } from '@/shared/lib/offline/offline-logout'
import { useEmployeeStore } from '@/features/employees/store/employee-store'

type QueryCache = { clear: () => void }
let queryCache: QueryCache | null = null

/** Providers register the React Query client so logout can drop user data. */
export function registerAuthQueryClient(client: QueryCache): void {
  queryCache = client
}

interface AuthState {
  accessToken: string | null
  refreshToken: string | null
  user: UserPayload | null
  selectedWarehouseId: string | null
}

interface AuthActions {
  setTokens: (accessToken: string, refreshToken: string) => void
  setUser: (user: UserPayload) => void
  setWarehouse: (warehouseId: string) => void
  logout: () => void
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
      refreshToken: null,
      user: null,
      selectedWarehouseId: null,

      // Actions
      setTokens: (accessToken, refreshToken) => {
        storage.setAccessToken(accessToken)
        storage.setRefreshToken(refreshToken)
        const user = decodeJwt(accessToken)
        set({ accessToken, refreshToken, user })
      },

      setUser: (user) => set({ user }),

      setWarehouse: (warehouseId) => set({ selectedWarehouseId: warehouseId }),

      logout: () => {
        runOfflineLogout()
        storage.clearTokens()
        useEmployeeStore.getState().clearEmployees()
        queryCache?.clear()
        set({ accessToken: null, refreshToken: null, user: null, selectedWarehouseId: null })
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
      name: 'wms-auth',
      partialize: (state) => ({
        accessToken: state.accessToken,
        refreshToken: state.refreshToken,
        user: state.user,
        selectedWarehouseId: state.selectedWarehouseId,
      }),
    }
  )
)
