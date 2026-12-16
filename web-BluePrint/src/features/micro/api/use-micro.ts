'use client'

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { microApi } from './micro-api'

export const microKeys = {
  all: ['micro'] as const,
  summary: ['micro', 'summary'] as const,
  products: (search: string) => ['micro', 'products', search] as const,
  history: (productId?: string) => ['micro', 'history', productId ?? 'all'] as const,
  capabilities: ['micro', 'capabilities'] as const,
}

export const useSummary = () => useQuery({ queryKey: microKeys.summary, queryFn: microApi.summary })

export const useProducts = (search: string) =>
  useQuery({ queryKey: microKeys.products(search), queryFn: () => microApi.listProducts({ search: search || undefined, limit: 200 }) })

export const useHistory = (productId?: string) =>
  useInfiniteQuery({
    queryKey: microKeys.history(productId),
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => microApi.history({ productId, cursor: pageParam, limit: 50 }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  })

export const useCapabilities = () => useQuery({ queryKey: microKeys.capabilities, queryFn: microApi.capabilities })

/** Every stock command refreshes balances, summary and history from the server. */
function useCommand<I, O>(fn: (input: I) => Promise<O>) {
  const qc = useQueryClient()
  return useMutation({ mutationFn: fn, onSuccess: () => qc.invalidateQueries({ queryKey: microKeys.all }) })
}

export const useCreateProduct = () => useCommand(microApi.createProduct)
export const useReceive = () => useCommand(microApi.receive)
export const useIssue = () => useCommand(microApi.issue)
