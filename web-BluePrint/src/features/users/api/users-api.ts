import { apiClient } from '@/shared/api'
import { Role } from '@/entities/auth/types'

export interface TenantUser {
  id: string
  email: string | null
  firstName: string
  lastName: string
  role: Role
  isActive: boolean
  /** null means every warehouse. */
  readWarehouseIds: string[] | null
  lastLoginAt: string | null
  createdAt: string
}

export const usersApi = {
  list: async (params?: { search?: string; cursor?: string; limit?: number; includeInactive?: boolean }): Promise<{ items: TenantUser[]; nextCursor: string | null }> => {
    const { data } = await apiClient.get<{ items: TenantUser[]; nextCursor: string | null }>('/users', { params })
    return data
  },
}
