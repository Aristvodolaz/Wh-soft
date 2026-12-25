import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { apiClient } from '@/shared/api'

export interface IntegrationKey {
  id: string
  name: string
  keyPrefix: string
  canWrite: boolean
  createdAt: string
  lastUsedAt: string | null
  revokedAt: string | null
}

const KEY = ['integration-keys']

export function useIntegrationKeys() {
  return useQuery({
    queryKey: KEY,
    queryFn: async () => (await apiClient.get<IntegrationKey[]>('/integration-keys')).data,
  })
}

/** The answer carries the key itself, once. Keep it in component state only. */
export function useCreateIntegrationKey() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (body: { name: string; canWrite: boolean }) =>
      (await apiClient.post<IntegrationKey & { key: string }>('/integration-keys', body)).data,
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  })
}

export function useRevokeIntegrationKey() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/integration-keys/${id}`)
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  })
}
