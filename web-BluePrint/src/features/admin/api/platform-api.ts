import { apiClient } from '@/shared/api'

// The shared client unwraps the server's { success, data, timestamp } envelope, so responses are the payload.

export type PlatformRole = 'PLATFORM_SUPER_ADMIN' | 'PLATFORM_ADMIN'

export interface PlatformMe {
  role: PlatformRole
  permissions: string[]
}

export type Plan = 'STARTER' | 'BUSINESS' | 'ENTERPRISE'
export type PlanModule = 'REPLENISHMENT' | 'SLOTTING' | 'WORKFORCE' | 'LOADING'

export interface OrganizationRow {
  id: string
  name: string
  slug: string
  operationalProfile: 'MICRO' | 'BUSINESS' | 'WMS'
  industryProfile: string
  /** Stored value. Show `effectiveSubscriptionStatus`: it also accounts for an elapsed trial and a blocked organisation. */
  subscriptionStatus: string
  effectiveSubscriptionStatus: string
  isActive: boolean
  activatedAt: string | null
  trialEndsAt: string | null
  /** End of the signed licence. null = no licence, or a licence without an end date. */
  licenseEndsAt?: string | null
  userCount: number
  /** IANA zone. Days in reports, forecasts and the dashboard follow it. */
  timeZone: string
  /** Contract plan. null until a platform administrator assigns it: no limits apply before that. */
  plan?: Plan | null
  /** null = every module of the plan. */
  planModules?: PlanModule[] | null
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

export type TrialPreset = 'DAYS_7' | 'DAYS_14' | 'DAYS_30' | 'MONTH_1' | 'MONTH_3'

/** One administrative action. `idempotencyKey` makes a retry of the same attempt a no-op on the server. */
export type SubscriptionAction =
  | { kind: 'status'; status: 'ACTIVE' | 'READ_ONLY' | 'SUSPENDED' }
  | { kind: 'resume' }
  | { kind: 'plan'; plan: Plan; modules?: PlanModule[] }
  | { kind: 'timeZone'; timeZone: string }
  | { kind: 'license'; license: string }
  | { kind: 'extend'; preset?: TrialPreset; until?: string }

export interface SubscriptionResult {
  changed: boolean
  /** Licence only: more users or warehouses than it allows. Work goes on, new ones are refused. */
  overLimit?: boolean
  subscriptionStatus: string
  effectiveSubscriptionStatus: string
  trialEndsAt: string | null
}

export interface HistoryEntry {
  id: string
  operation: string
  previousValues: Record<string, unknown> | null
  newValues: Record<string, unknown> | null
  reason: string | null
  createdAt: string
  actorUserId: string
  actorEmail: string | null
}

export const platformApi = {
  me: async (): Promise<PlatformMe> => {
    const { data } = await apiClient.get<PlatformMe>('/platform/me')
    return data
  },

  organizations: async (params: { page: number; pageSize: number; search?: string }): Promise<OrganizationPage> => {
    const { data } = await apiClient.get<OrganizationPage>('/platform/organizations', { params })
    return data
  },

  createOrganization: async (body: CreateOrganizationBody) => {
    const { data } = await apiClient.post<{ tenantId: string; created: boolean }>('/platform/organizations', body)
    return data
  },

  activate: async (id: string, timeZone: string) => {
    const { data } = await apiClient.post(`/platform/organizations/${id}/activate`, { timeZone })
    return data
  },

  inviteAdministrator: async (
    id: string,
    body: { email: string; firstName: string; lastName: string },
  ): Promise<IssuedInvitation> => {
    const { data } = await apiClient.post<IssuedInvitation>(`/platform/organizations/${id}/invitations`, body)
    return data
  },

  history: async (id: string): Promise<HistoryEntry[]> => {
    const { data } = await apiClient.get<HistoryEntry[]>(`/platform/organizations/${id}/history`)
    return data
  },

  subscriptionAction: async (
    id: string,
    action: SubscriptionAction,
    reason: string,
    idempotencyKey: string,
  ): Promise<SubscriptionResult> => {
    const base = `/platform/organizations/${id}`
    const common = { reason, idempotencyKey }
    const { data } =
      action.kind === 'status'
        ? await apiClient.post<SubscriptionResult>(`${base}/subscription/status`, { status: action.status, ...common })
        : action.kind === 'resume'
          ? await apiClient.post<SubscriptionResult>(`${base}/subscription/resume`, common)
          : action.kind === 'plan'
            ? await apiClient.post<SubscriptionResult>(`${base}/subscription/plan`, {
                plan: action.plan,
                modules: action.modules,
                ...common,
              })
            : action.kind === 'timeZone'
              ? await apiClient.post<SubscriptionResult>(`${base}/time-zone`, { timeZone: action.timeZone, ...common })
              : action.kind === 'license'
              ? await apiClient.post<SubscriptionResult>(`${base}/license`, { license: action.license, reason })
              : await apiClient.post<SubscriptionResult>(`${base}/trial/extend`, {
                  preset: action.preset,
                  until: action.until,
                  ...common,
                })
    return data
  },
}
