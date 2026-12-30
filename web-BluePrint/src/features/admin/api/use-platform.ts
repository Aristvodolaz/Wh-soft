'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { platformApi, type CreateOrganizationBody, type SubscriptionAction } from './platform-api'

export const platformKeys = {
  me: ['platform', 'me'] as const,
  organizations: (params: { page: number; pageSize: number; search: string }) =>
    ['platform', 'organizations', params] as const,
}

export function usePlatformMe(enabled: boolean) {
  return useQuery({ queryKey: platformKeys.me, queryFn: platformApi.me, enabled, retry: false })
}

export function useOrganizations(params: { page: number; pageSize: number; search: string }) {
  return useQuery({
    queryKey: platformKeys.organizations(params),
    queryFn: () => platformApi.organizations({ ...params, search: params.search || undefined }),
    placeholderData: (previous) => previous,
  })
}

export function useCreateOrganization() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (body: CreateOrganizationBody) => platformApi.createOrganization(body),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['platform', 'organizations'] }),
  })
}

export function useActivateOrganization() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (args: { id: string; timeZone: string }) => platformApi.activate(args.id, args.timeZone),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['platform', 'organizations'] }),
  })
}

export function useInviteAdministrator() {
  return useMutation({
    mutationFn: (args: { id: string; email: string; firstName: string; lastName: string }) =>
      platformApi.inviteAdministrator(args.id, {
        email: args.email,
        firstName: args.firstName,
        lastName: args.lastName,
      }),
  })
}

export function useOrganizationHistory(id: string | null) {
  return useQuery({
    queryKey: ['platform', 'history', id],
    queryFn: () => platformApi.history(id as string),
    enabled: id !== null,
  })
}

export function useSubscriptionAction() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (args: { id: string; action: SubscriptionAction; reason: string; idempotencyKey: string }) =>
      platformApi.subscriptionAction(args.id, args.action, args.reason, args.idempotencyKey),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['platform'] }),
  })
}
