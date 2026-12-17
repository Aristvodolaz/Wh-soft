'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { usePlatformMe } from '@/features/admin/api/use-platform'
import { FullPageSpinner } from '@/shared/ui/spinner'
import { ErrorState } from '@/shared/ui/error-state'

/**
 * Platform administration. A tenant session is not enough: the server must confirm a platform grant
 * (GET /platform/me). Anything else shows the access message, and the screen never renders.
 */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated)
  const [hydrated, setHydrated] = useState(false)

  // Wait for persisted tokens before deciding, as the dashboard layout does.
  useEffect(() => {
    if (useAuthStore.persist.hasHydrated()) setHydrated(true)
    return useAuthStore.persist.onFinishHydration(() => setHydrated(true))
  }, [])

  const signedIn = hydrated && isAuthenticated()

  useEffect(() => {
    if (hydrated && !isAuthenticated()) router.replace('/login')
  }, [hydrated, isAuthenticated, router])

  const me = usePlatformMe(signedIn)

  if (!signedIn || me.isPending) return <FullPageSpinner />

  if (me.isError) {
    return (
      <main className="mx-auto max-w-2xl p-6">
        <ErrorState
          title="Нет доступа"
          description="Раздел доступен только администраторам платформы."
        />
      </main>
    )
  }

  return (
    <div className="min-h-screen bg-neutral-50 text-neutral-900 dark:bg-neutral-900 dark:text-neutral-50">
      <header className="border-b border-neutral-200 bg-white px-6 py-3 dark:border-neutral-700 dark:bg-neutral-800">
        <span className="text-sm font-medium">Администрирование платформы</span>
        <span className="ml-3 text-sm text-neutral-500 dark:text-neutral-400">{roleLabel(me.data.role)}</span>
      </header>
      <main className="mx-auto max-w-6xl p-6">{children}</main>
    </div>
  )
}

function roleLabel(role: string): string {
  return role === 'PLATFORM_SUPER_ADMIN' ? 'Суперадминистратор' : 'Администратор платформы'
}
