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

/** One row of the exchange journal. Successful reads are not kept. */
export interface ExchangeLogRow {
  id: string
  createdAt: string
  keyName: string | null
  operation: string
  reference: string | null
  items: number | null
  status: number
  code: string | null
  message: string | null
  durationMs: number
  resolvedAt: string | null
}

const KEY = ['integration-keys']

export function useExchangeLog(errorsOnly: boolean) {
  return useQuery({
    queryKey: ['integration-log', errorsOnly],
    queryFn: async () =>
      (await apiClient.get<ExchangeLogRow[]>('/integration-keys/log', { params: errorsOnly ? { errors: 'true' } : {} })).data,
  })
}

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
