import { apiClient } from '@/shared/api'

/** Responses are wrapped by the server as { success, data, timestamp }. */
type Wrapped<T> = { data: T }

export type PlatformRole = 'PLATFORM_SUPER_ADMIN' | 'PLATFORM_ADMIN'

export interface PlatformMe {
  role: PlatformRole
  permissions: string[]
}

export interface OrganizationRow {
  id: string
  name: string
  slug: string
  operationalProfile: 'MICRO' | 'BUSINESS' | 'WMS'
  industryProfile: string
  subscriptionStatus: string
  isActive: boolean
  activatedAt: string | null
  trialEndsAt: string | null
  userCount: number
}

export interface OrganizationPage {
  items: OrganizationRow[]
  total: number
  page: number
  pageSize: number
}

export interface CreateOrganizationBody {
  name: string
  slug: string
  operationalProfile: OrganizationRow['operationalProfile']
  industryProfile: string
  provisioningKey: string
}

export interface IssuedInvitation {
  invitationId: string
  /** Returned once. The client keeps it in component state only, never in storage or logs. */
  token: string
  expiresAt: string
}

export const platformApi = {
  me: async (): Promise<PlatformMe> => {
    const { data } = await apiClient.get<Wrapped<PlatformMe>>('/platform/me')
    return data.data
  },

  organizations: async (params: { page: number; pageSize: number; search?: string }): Promise<OrganizationPage> => {
    const { data } = await apiClient.get<Wrapped<OrganizationPage>>('/platform/organizations', { params })
    return data.data
  },

  createOrganization: async (body: CreateOrganizationBody) => {
    const { data } = await apiClient.post<Wrapped<unknown>>('/platform/organizations', body)
    return data.data
  },

  activate: async (id: string) => {
    const { data } = await apiClient.post<Wrapped<unknown>>(`/platform/organizations/${id}/activate`, {})
    return data.data
  },

  inviteAdministrator: async (
    id: string,
    body: { email: string; firstName: string; lastName: string },
  ): Promise<IssuedInvitation> => {
    const { data } = await apiClient.post<Wrapped<IssuedInvitation>>(`/platform/organizations/${id}/invitations`, body)
    return data.data
  },
}
