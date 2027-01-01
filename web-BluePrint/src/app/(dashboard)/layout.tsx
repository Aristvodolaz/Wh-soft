'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { SubscriptionNotice, useReadOnlyReason } from '@/features/micro/components/micro-shell'
import { WriteBlockContext } from '@/shared/lib/write-block'
import { AppLayout } from '@/widgets/layout/app-layout'
import { FullPageSpinner } from '@/shared/ui/spinner'

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const router = useRouter()
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated)
  // Wait for the startup silent refresh before deciding (avoids a false redirect to /login on reload)
  const ready = useAuthStore((s) => s.ready)

  useEffect(() => {
    if (ready && !isAuthenticated()) router.replace('/login')
  }, [ready, isAuthenticated, router])

  if (!ready || !isAuthenticated()) {
    return <FullPageSpinner />
  }

  return (
    <ReadOnlyAware>
      <AppLayout>
        <SubscriptionNotice bannerOnly />
        {children}
      </AppLayout>
    </ReadOnlyAware>
  )
}

/** Mounted only for a signed-in user: the state is read from the server. */
function ReadOnlyAware({ children }: { children: React.ReactNode }) {
  return <WriteBlockContext.Provider value={useReadOnlyReason()}>{children}</WriteBlockContext.Provider>
}
