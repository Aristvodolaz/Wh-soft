'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { usePlatformMe } from '@/features/admin/api/use-platform'
import { FullPageSpinner } from '@/shared/ui/spinner'
import { ErrorState } from '@/shared/ui/error-state'
import { QueryError } from '@/shared/ui/query-error'
import Link from 'next/link'
import { LogOut, ShieldCheck } from 'lucide-react'
import toast from 'react-hot-toast'
import { isAxiosError } from 'axios'
import { apiClient } from '@/shared/api/client'
import { storage } from '@/shared/lib/storage'

/**
 * Platform administration. A tenant session is not enough: the server must confirm a platform grant
 * (GET /platform/me). Anything else shows the access message, and the screen never renders.
 */
export default function AdminLayout({ children }: { children: React.ReactNode }) {
  const router = useRouter()
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated)
  // Wait for the startup silent refresh before deciding, as the dashboard layout does.
  const hydrated = useAuthStore((s) => s.ready)

  const signedIn = hydrated && isAuthenticated()

  useEffect(() => {
    if (hydrated && !isAuthenticated()) router.replace('/login')
  }, [hydrated, isAuthenticated, router])

  const me = usePlatformMe(signedIn)

  // Same order as the MICRO shell and dashboard top bar: clear local state first, then tell the server.
  const handleLogout = () => {
    const token = storage.getAccessToken()
    useAuthStore.getState().logout()
    if (token) {
      void apiClient.post('/auth/logout', {}, { headers: { Authorization: `Bearer ${token}` } }).catch(() => undefined)
    }
    toast.success('Вы вышли из системы')
    router.replace('/login')
  }

  if (!signedIn || me.isPending) return <FullPageSpinner />

  // Only a refusal means "no access"; a network or server failure can be retried.
  if (me.isError && !(isAxiosError(me.error) && [401, 403, 404].includes(me.error.response?.status ?? 0))) {
    return (
      <main className="mx-auto max-w-2xl p-6">
        <QueryError query={me} />
      </main>
    )
  }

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
      <header className="flex flex-wrap items-center gap-y-1 border-b border-neutral-200 bg-white px-4 py-3 sm:px-6 dark:border-neutral-700 dark:bg-neutral-800">
        <span className="text-sm font-medium">Администрирование платформы</span>
        <span className="ml-3 text-sm text-neutral-500 dark:text-neutral-400">{roleLabel(me.data.role)}</span>
        <Link
          href="/security"
          className="ml-auto flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-neutral-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 dark:hover:bg-neutral-700"
        >
          <ShieldCheck aria-hidden="true" className="h-4 w-4" /> Защита входа
        </Link>
        <button
          type="button"
          onClick={handleLogout}
          className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-neutral-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 dark:hover:bg-neutral-700"
        >
          <LogOut aria-hidden="true" className="h-4 w-4" /> Выйти
        </button>
      </header>
      <main className="mx-auto max-w-6xl p-6">{children}</main>
    </div>
  )
}

function roleLabel(role: string): string {
  return role === 'PLATFORM_SUPER_ADMIN' ? 'Суперадминистратор' : 'Администратор платформы'
}
