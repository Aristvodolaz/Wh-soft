'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { MicroShell } from '@/features/micro/components/micro-shell'
import { FullPageSpinner } from '@/shared/ui/spinner'

export default function MicroLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated)
  // Wait for the startup silent refresh before deciding.
  const hydrated = useAuthStore((s) => s.ready)

  useEffect(() => {
    if (hydrated && !isAuthenticated()) router.replace('/login')
  }, [hydrated, isAuthenticated, router])

  if (!hydrated || !isAuthenticated()) return <FullPageSpinner />
  return <MicroShell>{children}</MicroShell>
}
