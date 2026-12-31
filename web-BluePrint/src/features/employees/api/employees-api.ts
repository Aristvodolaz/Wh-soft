import { apiClient } from '@/shared/api'
import { Role } from '@/entities/auth/types'

export interface CreateEmployeeBody {
  email: string
  password: string
  pin?: string
  firstName: string
  lastName: string
  role: Role
  warehouseId: string
}

export const employeesApi = {
  create: async (body: CreateEmployeeBody) => {
    const { data } = await apiClient.post('/employees', body)
    return data
  },
  updateProfile: async (id: string, body: { firstName: string; lastName: string }) => {
    const { data } = await apiClient.patch(`/employees/${id}/profile`, body)
    return data
  },
  changeRole: async (id: string, role: Role) => {
    const { data } = await apiClient.patch(`/employees/${id}/role`, { role })
    return data
  },
  setWarehouseAccess: async (id: string, warehouseIds: string[] | null) => {
    await apiClient.put(`/employees/${id}/warehouse-access`, { warehouseIds })
  },
  setPin: async (id: string, pin: string) => {
    await apiClient.post(`/employees/${id}/pin`, { pin })
  },
  activate: async (id: string) => {
    await apiClient.post(`/employees/${id}/activate`)
  },
  deactivate: async (id: string) => {
    const { data } = await apiClient.post(`/employees/${id}/deactivate`)
    return data
  },
}
