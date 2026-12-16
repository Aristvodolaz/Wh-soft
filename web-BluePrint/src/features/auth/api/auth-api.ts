import { apiClient, refreshClient } from '@/shared/api/interceptors'
import type { LoginDto, MobilePinLoginDto, RefreshTokenDto, TokenResponse } from '@/entities/auth/types'

export const authApi = {
  login: async (dto: LoginDto): Promise<TokenResponse> => {
    const { data } = await apiClient.post<TokenResponse>('/auth/login', dto)
    return data
  },

  refresh: async (dto: RefreshTokenDto): Promise<TokenResponse> => {
    const { data } = await refreshClient.post<TokenResponse | { data: TokenResponse }>(
      '/auth/refresh',
      {},
      { headers: { Authorization: `Bearer ${dto.refreshToken}` } },
    )
    if (data && typeof data === 'object' && 'data' in data && data.data?.accessToken) {
      return data.data
    }
    return data as TokenResponse
  },

  mobilePin: async (dto: MobilePinLoginDto): Promise<TokenResponse> => {
    const { data } = await apiClient.post<TokenResponse>('/auth/mobile-pin', dto)
    return data
  },
}
