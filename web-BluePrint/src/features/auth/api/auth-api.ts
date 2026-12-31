import { apiClient, refreshAccessToken } from '@/shared/api/interceptors'
import type { LoginDto, MobilePinLoginDto, TokenResponse, TwoFactorStatus } from '@/entities/auth/types'

export const authApi = {
  login: async (dto: LoginDto): Promise<TokenResponse> => {
    const { data } = await apiClient.post<TokenResponse>('/auth/login', dto)
    return data
  },

  /** Silent refresh from the HttpOnly cookie; stores the new access token in memory. */
  refresh: (): Promise<string> => refreshAccessToken(),

  mobilePin: async (dto: MobilePinLoginDto): Promise<TokenResponse> => {
    const { data } = await apiClient.post<TokenResponse>('/auth/mobile-pin', dto)
    return data
  },

  twoFactorStatus: async (): Promise<TwoFactorStatus> => (await apiClient.get<TwoFactorStatus>('/auth/2fa')).data,

  twoFactorSetup: async (password: string): Promise<{ secret: string; otpauthUrl: string }> => {
    const { data } = await apiClient.post<{ secret: string; otpauthUrl: string }>('/auth/2fa/setup', { password })
    return data
  },

  twoFactorEnable: async (code: string): Promise<{ recoveryCodes: string[] }> => {
    const { data } = await apiClient.post<{ recoveryCodes: string[] }>('/auth/2fa/enable', { code })
    return data
  },

  twoFactorDisable: async (code: string): Promise<void> => {
    await apiClient.post('/auth/2fa/disable', { code })
  },
}
