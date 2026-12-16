'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { ArrowLeftRight, Boxes, History, Home, Settings } from 'lucide-react'
import { Navigation, type NavigationItem } from '@/shared/ui'
import { ThemeToggle } from '@/shared/ui/theme-toggle'

const icon = 'h-4 w-4'
export const MICRO_NAV: NavigationItem[] = [
  { href: '/micro', label: 'Главная', icon: <Home className={icon} /> },
  { href: '/micro/inventory', label: 'Товары', icon: <Boxes className={icon} /> },
  { href: '/micro/operations', label: 'Операции', icon: <ArrowLeftRight className={icon} /> },
  { href: '/micro/history', label: 'История', icon: <History className={icon} /> },
  { href: '/micro/settings', label: 'Настройки', icon: <Settings className={icon} /> },
]

/** Longest matching nav href wins, so /micro/inventory/new keeps "Товары" current. */
export function activeHref(pathname: string): string {
  const match = MICRO_NAV.filter((i) => i.href === pathname || (i.href !== '/micro' && pathname.startsWith(`${i.href}/`)))
  return match.sort((a, b) => b.href.length - a.href.length)[0]?.href ?? '/micro'
}

export function MicroShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() ?? '/micro'
  return (
    <div className="flex min-h-screen flex-col bg-[var(--ds-color-surface-page)] md:flex-row">
      <aside className="border-b border-[color:var(--ds-color-border-default)] bg-[var(--ds-color-surface-default)] p-2 md:w-56 md:border-b-0 md:border-r md:p-4">
        <div className="mb-2 flex items-center justify-between px-2 md:mb-4">
          <span className="text-base font-semibold text-[color:var(--ds-color-text-primary)]">INVENTUM</span>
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
      </aside>
      <main className="min-w-0 flex-1 p-4 md:p-6">{children}</main>
    </div>
  )
}
