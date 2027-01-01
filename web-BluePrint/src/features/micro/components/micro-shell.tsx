'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { ArrowLeftRight, BarChart3, Boxes, History, Home, LogOut, MapPin, Settings } from 'lucide-react'
import toast from 'react-hot-toast'
import { Navigation, SubscriptionBanner, SubscriptionStatus, type NavigationItem, type SubscriptionState } from '@/shared/ui'
import { formatDate } from '@/shared/lib/format'
import { WriteBlockContext } from '@/shared/lib/write-block'
import { useCapabilities } from '../api/use-micro'
import { subscriptionErrorText } from '../lib/format'
import { ThemeToggle } from '@/shared/ui/theme-toggle'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { apiClient } from '@/shared/api/client'
import { storage } from '@/shared/lib/storage'

const icon = 'h-4 w-4'
export const MICRO_NAV: NavigationItem[] = [
  { href: '/micro', label: 'Главная', icon: <Home className={icon} /> },
  { href: '/micro/inventory', label: 'Товары', icon: <Boxes className={icon} /> },
  { href: '/micro/operations', label: 'Операции', icon: <ArrowLeftRight className={icon} /> },
  { href: '/micro/zones', label: 'Зоны', icon: <MapPin className={icon} /> },
  { href: '/micro/analysis', label: 'Анализ', icon: <BarChart3 className={icon} /> },
  { href: '/micro/history', label: 'История', icon: <History className={icon} /> },
  { href: '/micro/settings', label: 'Настройки', icon: <Settings className={icon} /> },
]

/** Longest matching nav href wins, so /micro/inventory/new keeps "Товары" current. */
export function activeHref(pathname: string): string {
  const match = MICRO_NAV.filter((i) => i.href === pathname || (i.href !== '/micro' && pathname.startsWith(`${i.href}/`)))
  return match.sort((a, b) => b.href.length - a.href.length)[0]?.href ?? '/micro'
}

/** Whole days left until the end of the trial or licence (ceil), for the banner that appears in the last two weeks. */
export function daysLeft(endsAt: string | null | undefined, now = Date.now()): number | undefined {
  if (!endsAt) return undefined
  return Math.ceil((new Date(endsAt).getTime() - now) / 86_400_000)
}

/** Subscription state of the signed-in company: status with text and icon, trial end, and a notice when access is limited. */
export function SubscriptionNotice({ bannerOnly = false }: { bannerOnly?: boolean }) {
  const caps = useCapabilities()
  // A suspended company cannot read capabilities either (403); the refusal itself carries the status.
  const status = (deniedStatus(caps.error) ?? caps.data?.subscriptionStatus) as SubscriptionState | undefined
  if (!status) return null
  const trialEndsAt = caps.data?.trialEndsAt ?? null
  const banner = (
    <SubscriptionBanner
      status={status}
      trialDaysLeft={daysLeft(trialEndsAt)}
      licenseDaysLeft={daysLeft(caps.data?.licenseEndsAt)}
    />
  )
  if (bannerOnly) return <div className="px-6 pt-4 empty:hidden">{banner}</div>
  return (
    <div className="mb-4 space-y-2">
      <p className="flex flex-wrap items-center gap-2 text-sm text-[color:var(--ds-color-text-secondary)]">
        <SubscriptionStatus status={status} />
        {status === 'TRIAL' && trialEndsAt && <span>до {formatDate(trialEndsAt)}</span>}
      </p>
      {banner}
    </div>
  )
}

/** Subscription status from a SubscriptionGuard refusal (403 with code SUBSCRIPTION_*), if that is what the error is. */
export function deniedStatus(error: unknown): string | undefined {
  const data = (error as { response?: { data?: { code?: string; details?: { subscriptionStatus?: string | null } } } })?.response?.data
  return data?.code?.startsWith('SUBSCRIPTION_') ? data.details?.subscriptionStatus ?? undefined : undefined
}

/** Why changes are off for the whole company, or null. The server refuses them by the same state. */
export function useReadOnlyReason(): string | null {
  const { data } = useCapabilities()
  return data?.readOnly ? subscriptionErrorText('SUBSCRIPTION_READ_ONLY', data.subscriptionStatus) : null
}

export function MicroShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '/micro'
  const router = useRouter()
  const logout = useAuthStore((s) => s.logout)
  const user = useAuthStore((s) => s.user)
  const readOnlyReason = useReadOnlyReason()

  // Same order as the dashboard top bar: clear local state first, then tell the server.
  const handleLogout = () => {
    const token = storage.getAccessToken()
    logout()
    if (token) {
      void apiClient
        .post('/auth/logout', {}, { headers: { Authorization: `Bearer ${token}` } })
        .catch(() => undefined)
    }
    toast.success('Вы вышли из системы')
    router.replace('/login')
  }

  return (
    <div className="flex min-h-screen flex-col bg-[var(--ds-color-surface-page)] md:flex-row">
      <aside className="flex flex-col border-b border-[color:var(--ds-color-border-default)] bg-[var(--ds-color-surface-default)] p-3 md:w-60 md:border-b-0 md:border-r md:p-4">
        <div className="mb-3 flex items-center justify-between gap-2 px-1 md:mb-6">
          <span className="flex items-center gap-2">
            {/* Brand symbol from design-system/brand; the wordmark is text so it follows the theme. */}
            <img src="/brand/inventum-symbol.svg" alt="" width={28} height={28} />
            <span className="text-base font-bold tracking-wide text-[color:var(--ds-color-text-primary)]">ИНВЕНТУМ</span>
          </span>
          <ThemeToggle />
        </div>
        <Navigation
          aria-label="Основная навигация"
          items={MICRO_NAV}
          activeHref={activeHref(pathname)}
          renderLink={(item, props) => (
            <Link href={item.href} {...props} />
          )}
        />
        <div className="mt-auto hidden border-t border-[color:var(--ds-color-border-default)] pt-3 md:block">
          {user?.email && (
            <p className="mb-2 truncate px-2 text-xs text-[color:var(--ds-color-text-secondary)]" title={user.email}>
              {user.email}
            </p>
          )}
          <button
            type="button"
            onClick={handleLogout}
            className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-sm text-[color:var(--ds-color-text-primary)] hover:bg-[var(--ds-color-surface-sunken)] focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
          >
            <LogOut aria-hidden="true" className={icon} /> Выйти
          </button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-6">
        {/* Small screens: the sidebar is a top strip, so the logout button lives in the page header. */}
        <div className="mb-3 flex justify-end md:hidden">
          <button
            type="button"
            onClick={handleLogout}
            className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-[color:var(--ds-color-text-primary)] hover:bg-[var(--ds-color-surface-sunken)]"
          >
            <LogOut aria-hidden="true" className={icon} /> Выйти
          </button>
        </div>
        <SubscriptionNotice />
        <WriteBlockContext.Provider value={readOnlyReason}>{children}</WriteBlockContext.Provider>
      </main>
    </div>
  )
}
