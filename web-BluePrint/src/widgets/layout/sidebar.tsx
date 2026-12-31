 'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@/shared/lib/cn'
import {
  LayoutDashboard,
  Warehouse,
  Package,
  ShoppingCart,
  ClipboardList,
  Users,
  BarChart3,
  Plug,
  Settings,
  ChevronLeft,
  ChevronRight,
  Truck,
  ClipboardCheck,
  UserCheck,
  FileDown,
  LineChart,
  Boxes,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { usePermissions, useRole, type Permissions } from '@/shared/hooks/use-permissions'

type NavKey = keyof Permissions['nav']

interface NavItem {
  href: string
  label: string
  icon: React.ReactNode
  badge?: number
  permKey?: NavKey
}

const bottomItems: NavItem[] = [
  { href: '/settings', label: 'Настройки', icon: <Settings className="h-5 w-5" /> },
]

const ROLE_BADGE_COLOR: Record<string, string> = {
  SUPER_ADMIN: 'bg-danger-100 text-danger-700',
  WAREHOUSE_ADMIN: 'bg-primary-100 text-primary-700',
  MANAGER: 'bg-warning-100 text-warning-700',
  WORKER: 'bg-neutral-100 text-neutral-600',
  ANALYST: 'bg-success-100 text-success-700',
}
const ROLE_LABEL: Record<string, string> = {
  SUPER_ADMIN: 'Супер-Адм.',
  WAREHOUSE_ADMIN: 'Адм. склада',
  MANAGER: 'Менеджер',
  WORKER: 'Рабочий',
  ANALYST: 'Аналитик',
}

export function Sidebar() {
  const pathname = usePathname()
  // On a phone the open menu would leave a third of the screen for the page.
  const [collapsed, setCollapsed] = useState(() => typeof window !== 'undefined' && window.innerWidth < 768)
  const { nav } = usePermissions()

  const [narrow, setNarrow] = useState(false)
  const asideRef = useRef<HTMLElement>(null)
  const overlay = narrow && !collapsed

  // Narrowing the window or following a link closes the menu that would cover the page.
  useEffect(() => {
    const media = window.matchMedia?.('(max-width: 767px)')
    if (!media) return
    const sync = () => {
      setNarrow(media.matches)
      if (media.matches) setCollapsed(true)
    }
    sync()
    media.addEventListener?.('change', sync)
    return () => media.removeEventListener?.('change', sync)
  }, [pathname])

  // While the menu covers the page: Escape closes it and the page behind takes no focus.
  useEffect(() => {
    const aside = asideRef.current
    if (!overlay || !aside?.parentElement) return
    const behind = Array.from(aside.parentElement.children).filter((el) => el !== aside && !el.hasAttribute('data-backdrop'))
    behind.forEach((el) => el.setAttribute('inert', ''))
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setCollapsed(true)
    window.addEventListener('keydown', onKey)
    return () => {
      behind.forEach((el) => el.removeAttribute('inert'))
      window.removeEventListener('keydown', onKey)
    }
  }, [overlay])

  const closeOverlay = () => {
    if (overlay) setCollapsed(true)
  }
  const role = useRole()

  const ALL_NAV: NavItem[] = [
    { href: '/dashboard',          label: 'Дашборд',        icon: <LayoutDashboard className="h-5 w-5" />, permKey: 'dashboard' as NavKey },
    { href: '/warehouses',         label: 'Склад',           icon: <Warehouse className="h-5 w-5" />,       permKey: 'warehouses' as NavKey },
    { href: '/receiving',          label: 'Приёмка',         icon: <Truck className="h-5 w-5" />,           permKey: 'receiving' as NavKey },
    { href: '/inventory/products', label: 'Товары',          icon: <Package className="h-5 w-5" />,         permKey: 'products' as NavKey },
    { href: '/inventory',          label: 'Остатки',         icon: <Boxes className="h-5 w-5" />,           permKey: 'products' as NavKey },
    { href: '/orders',             label: 'Заказы',          icon: <ShoppingCart className="h-5 w-5" />,    permKey: 'orders' as NavKey },
    { href: '/tasks',              label: 'Задачи',          icon: <ClipboardList className="h-5 w-5" />,   permKey: 'tasks' as NavKey },
    { href: '/tasks/my',           label: 'Мои задачи',      icon: <UserCheck className="h-5 w-5" />,       permKey: 'myTasks' as NavKey },
    { href: '/employees',          label: 'Сотрудники',      icon: <Users className="h-5 w-5" />,           permKey: 'employees' as NavKey },
    { href: '/employees/forecast', label: 'Прогноз персонала', icon: <LineChart className="h-5 w-5" />,       permKey: 'employees' as NavKey },
    { href: '/analytics',          label: 'Аналитика',       icon: <BarChart3 className="h-5 w-5" />,       permKey: 'analytics' as NavKey },
    { href: '/analytics/recommendations', label: 'Рекомендации', icon: <BarChart3 className="h-5 w-5" />, permKey: 'analytics' as NavKey },
    { href: '/analytics/reports',  label: 'Отчёты',          icon: <FileDown className="h-5 w-5" />,        permKey: 'analytics' as NavKey },
    { href: '/inventory/audit',    label: 'Инвентаризация',  icon: <ClipboardCheck className="h-5 w-5" />, permKey: 'audit' as NavKey },
    { href: '/integrations',       label: 'Интеграции',      icon: <Plug className="h-5 w-5" />,            permKey: 'integrations' as NavKey },
  ]
  const navItems = ALL_NAV.filter((item) => !item.permKey || nav[item.permKey])

  const isActive = (href: string) => {
    if (href === '/dashboard' || href === '/analytics') return pathname === href
    if (href === '/inventory') return pathname === href
    if (href === '/employees' && pathname.startsWith('/employees/forecast')) return false
    return pathname.startsWith(href)
  }

  return (
    <>
    {/* On a phone the open menu lies over the page; this keeps the page where it was. */}
    {!collapsed && <div aria-hidden="true" className="w-14 shrink-0 md:hidden" />}
    {overlay && (
      <div data-backdrop aria-hidden="true" onClick={closeOverlay} className="fixed inset-0 z-30 bg-black/30" />
    )}
    <aside
      ref={asideRef}
      // Any link, also the one to the current page, closes the covering menu.
      onClick={(e) => (e.target as Element).closest('a') && closeOverlay()}
      className={cn(
        'flex flex-col h-full bg-white border-r border-neutral-200 dark:bg-neutral-900 dark:border-neutral-700 transition-all duration-200',
        collapsed ? 'w-14' : 'w-60 max-md:fixed max-md:inset-y-0 max-md:left-0 max-md:z-40 max-md:shadow-lg'
      )}
    >
      {/* Logo */}
      <div className="flex items-center h-14 px-4 border-b border-neutral-100 dark:border-neutral-700 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="shrink-0 w-7 h-7 bg-primary-500 rounded-lg flex items-center justify-center">
            <svg viewBox="0 0 24 24" fill="none" className="w-4 h-4">
              <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" stroke="white" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
            </svg>
          </div>
          {!collapsed && (
            <div className="min-w-0 flex-1">
              <span className="font-semibold text-neutral-900 dark:text-neutral-100 text-sm truncate block">Инвентум</span>
              {role && (
                <span className={cn(
                  'inline-block text-[10px] font-medium px-1.5 py-0.5 rounded-full leading-none mt-0.5',
                  ROLE_BADGE_COLOR[role] ?? 'bg-neutral-100 text-neutral-600'
                )}>
                  {ROLE_LABEL[role] ?? role}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Nav */}
      <nav className="flex-1 overflow-y-auto py-3 scrollbar-thin">
        <ul className="space-y-0.5 px-2">
          {navItems.map((item) => (
            <li key={item.href}>
              <Link
                href={item.href}
                title={collapsed ? item.label : undefined}
                aria-label={collapsed ? item.label : undefined}
                className={cn(
                  'flex items-center gap-3 h-9 rounded-md px-2.5 text-sm font-medium transition-colors',
                  isActive(item.href)
                    ? 'bg-primary-50 text-primary-700 dark:bg-primary-900 dark:text-primary-100'
                    : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-neutral-100'
                )}
              >
                <span className={cn('shrink-0', isActive(item.href) ? 'text-primary-600 dark:text-primary-100' : '')}>
                  {item.icon}
                </span>
                {!collapsed && (
                  <span className="truncate flex-1">{item.label}</span>
                )}
                {!collapsed && item.badge !== undefined && item.badge > 0 && (
                  <span className="ml-auto shrink-0 bg-primary-500 text-white text-xs rounded-full px-1.5 py-0.5 leading-none">
                    {item.badge}
                  </span>
                )}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {/* Bottom */}
      <div className="border-t border-neutral-100 dark:border-neutral-700 py-3 px-2">
        <ul className="space-y-0.5">
          {bottomItems.map((item) => (
            <li key={item.href}>
              <Link
                href={item.href}
                title={collapsed ? item.label : undefined}
                aria-label={collapsed ? item.label : undefined}
                className={cn(
                  'flex items-center gap-3 h-9 rounded-md px-2.5 text-sm font-medium transition-colors',
                  isActive(item.href)
                    ? 'bg-primary-50 text-primary-700 dark:bg-primary-900 dark:text-primary-100'
                    : 'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-neutral-100'
                )}
              >
                <span className="shrink-0">{item.icon}</span>
                {!collapsed && <span>{item.label}</span>}
              </Link>
            </li>
          ))}
        </ul>

        {/* Collapse toggle */}
        <button
          onClick={() => setCollapsed(!collapsed)}
          aria-label={collapsed ? 'Развернуть меню' : undefined}
          title={collapsed ? 'Развернуть меню' : undefined}
          className="mt-2 flex items-center gap-3 h-9 w-full rounded-md px-2.5 text-sm text-neutral-400 hover:bg-neutral-100 hover:text-neutral-600 dark:hover:bg-neutral-800 dark:hover:text-neutral-100 transition-colors"
        >
          <span className="shrink-0">
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronLeft className="h-4 w-4" />}
          </span>
          {!collapsed && <span>Свернуть</span>}
        </button>
      </div>
    </aside>
    </>
  )
}
