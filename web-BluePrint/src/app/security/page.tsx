'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { resolvePostLoginPath } from '@/features/auth/components/login-form'
import { TwoFactorCard } from '@/features/auth/components/two-factor-card'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { Button } from '@/shared/ui/button'
import { FullPageSpinner } from '@/shared/ui/spinner'

/**
 * Sign-in protection outside every workspace: an administrator who must first turn on the second factor
 * can open neither the dashboard nor /admin.
 */
export default function SecurityPage() {
  const router = useRouter()
  const ready = useAuthStore((s) => s.ready)
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated)
  const tenantSlug = useAuthStore((s) => s.user?.tenantSlug)
  const signedIn = ready && isAuthenticated()

  useEffect(() => {
    if (ready && !isAuthenticated()) router.replace('/login')
  }, [ready, isAuthenticated, router])

  if (!signedIn) return <FullPageSpinner />
  return (
    <main className="min-h-screen bg-neutral-50 p-4 text-neutral-900 dark:bg-neutral-900 dark:text-neutral-50 sm:p-6">
      <div className="mx-auto max-w-2xl space-y-6">
        <h1 className="text-2xl font-bold">Защита входа</h1>
        <TwoFactorCard />
        <Button variant="secondary" type="button" onClick={async () => router.push(await resolvePostLoginPath(tenantSlug))}>
          На главную
        </Button>
      </div>
    </main>
  )
}
