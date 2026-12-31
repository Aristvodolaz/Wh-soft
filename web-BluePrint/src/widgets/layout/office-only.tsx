'use client'

import Link from 'next/link'
import { ClipboardList, Lock } from 'lucide-react'
import { Role } from '@/entities/auth/types'
import { useHasRole } from '@/shared/hooks/use-permissions'
import { EmptyState } from '@/shared/ui/empty-state'

/** The server refuses these sections to a worker: point to their work instead of a page of failed requests. */
export function OfficeOnly({ children }: { children: React.ReactNode }) {
  if (!useHasRole(Role.WORKER)) return children
  return (
    <EmptyState
      icon={<ClipboardList className="h-12 w-12" />}
      title="Раздел для менеджера склада"
      description="Приёмка, сборка и размещение приходят вам заданиями."
      action={
        <Link href="/tasks/my" className="text-sm font-medium text-primary-600 hover:underline dark:text-primary-400">
          Открыть мои задачи
        </Link>
      }
    />
  )
}

/** A section reached by address that the server keeps for other roles. */
export function RoleOnly({ roles, children }: { roles: Role[]; children: React.ReactNode }) {
  if (useHasRole(...roles)) return children
  return (
    <EmptyState
      icon={<Lock className="h-12 w-12" />}
      title="Раздел недоступен вашей роли"
      description="Если он нужен для работы, обратитесь к администратору организации."
    />
  )
}
