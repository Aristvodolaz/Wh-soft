import { apiClient, refreshAccessToken } from '@/shared/api/interceptors'
import type { LoginDto, MobilePinLoginDto, TokenResponse } from '@/entities/auth/types'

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
}
