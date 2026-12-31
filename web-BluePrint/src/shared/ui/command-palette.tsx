'use client'

import { useEffect, useState, useRef, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { useWarehouses } from '@/features/warehouses/api/use-warehouses'
import { useProductSearch } from '@/features/inventory/api/use-inventory'
import { useOrderSearch } from '@/features/orders/api/use-orders'
import { Search, Warehouse, Package, ShoppingCart, Truck, LayoutDashboard, X, Boxes, ClipboardList } from 'lucide-react'
import { cn } from '@/shared/lib/cn'
import { Button } from '@/shared/ui/button'
import { isAxiosError } from 'axios'
import { orderStatusLabel } from '@/entities/order/types'
import { Role } from '@/entities/auth/types'
import { useHasRole, usePermissions } from '@/shared/hooks/use-permissions'

interface CommandItem {
  id: string
  label: string
  sublabel?: string
  icon: React.ReactNode
  href: string
  group: string
}

export function CommandPalette() {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const router = useRouter()

  const { nav } = usePermissions()
  const isWorker = useHasRole(Role.WORKER)
  // Not for a role the server refuses.
  const enabled = open && !isWorker
  const typed = query.trim()
  // The server is asked after a pause in typing.
  const [term, setTerm] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setTerm(typed), 300)
    return () => clearTimeout(timer)
  }, [typed])
  const warehousesQuery = useWarehouses(enabled)
  const productsQuery = useProductSearch(term, enabled && !!term)
  const ordersQuery = useOrderSearch(term, enabled && !!term)
  const warehouses = warehousesQuery.data
  // Answers to an earlier text are not shown under a new one.
  const products = term === typed ? productsQuery.data?.items : undefined
  const orders = term === typed ? ordersQuery.data?.items : undefined
  const searching = enabled && !!typed && (term !== typed || productsQuery.isLoading || ordersQuery.isLoading)
  const more = [productsQuery, ordersQuery].some((q) => q.data?.nextCursor)
  // A role without access to a list (403) is normal here, not a failure to report.
  const failed = [warehousesQuery, productsQuery, ordersQuery].filter(
    (q) => q.isLoadingError && !(isAxiosError(q.error) && q.error.response?.status === 403),
  )

  const staticItems: CommandItem[] = [
    { id: 'dashboard', label: 'Дашборд', icon: <LayoutDashboard className="h-4 w-4" />, href: '/dashboard', group: 'Навигация' },
    { id: 'warehouses', label: 'Склады', icon: <Warehouse className="h-4 w-4" />, href: '/warehouses', group: 'Навигация' },
    { id: 'receiving', label: 'Приёмка', icon: <Truck className="h-4 w-4" />, href: '/receiving', group: 'Навигация' },
    { id: 'orders', label: 'Заказы', icon: <ShoppingCart className="h-4 w-4" />, href: '/orders', group: 'Навигация' },
    { id: 'products', label: 'Товары', icon: <Package className="h-4 w-4" />, href: '/inventory/products', group: 'Навигация' },
    { id: 'inventory', label: 'Остатки', icon: <Boxes className="h-4 w-4" />, href: '/inventory', group: 'Навигация' },
    { id: 'myTasks', label: 'Мои задачи', icon: <ClipboardList className="h-4 w-4" />, href: '/tasks/my', group: 'Навигация' },
  ].filter(({ id }) =>
    // The server refuses these lists to a worker; the rest follows the menu.
    isWorker ? id === 'myTasks' : id === 'inventory' ? nav.products : nav[id as keyof typeof nav],
  )

  const warehouseItems: CommandItem[] =
    warehouses?.map((w) => ({
      id: `w-${w.id}`,
      label: w.name,
      sublabel: w.code,
      icon: <Warehouse className="h-4 w-4" />,
      href: `/warehouses/${w.id}`,
      group: 'Склады',
    })) ?? []
  const foundItems: CommandItem[] = [
    ...(products?.map((p) => ({
      id: `p-${p.id}`,
      label: p.name,
      sublabel: p.sku,
      icon: <Package className="h-4 w-4" />,
      href: `/inventory/products?search=${encodeURIComponent(p.sku)}`,
      group: 'Товары',
    })) ?? []),
    ...(orders?.map((o) => ({
      id: `o-${o.id}`,
      label: o.orderNumber ?? `Заказ ${o.id.slice(0, 8)}`,
      sublabel: [orderStatusLabel(o), o.customerName].filter(Boolean).join(' · '),
      icon: <ShoppingCart className="h-4 w-4" />,
      href: `/orders/${o.id}`,
      group: 'Заказы',
    })) ?? []),
  ]

  const allItems = !typed
    ? staticItems
    : [
        ...[...staticItems, ...warehouseItems].filter((item) =>
          [item.label, item.sublabel].some((text) => text?.toLowerCase().includes(typed.toLowerCase())),
        ),
        ...foundItems,
      ]

  // Group items
  const grouped = allItems.reduce<Record<string, CommandItem[]>>((acc, item) => {
    if (!acc[item.group]) acc[item.group] = []
    acc[item.group].push(item)
    return acc
  }, {})

  const flatItems = Object.values(grouped).flat()

  const handleOpen = useCallback(() => {
    setOpen(true)
    setQuery('')
    setSelectedIndex(0)
    setTimeout(() => inputRef.current?.focus(), 50)
  }, [])

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        handleOpen()
      }
      if (e.key === 'Escape') setOpen(false)
    }
    const handleCustom = () => handleOpen()
    window.addEventListener('keydown', handleKey)
    window.addEventListener('open-command-palette', handleCustom)
    return () => {
      window.removeEventListener('keydown', handleKey)
      window.removeEventListener('open-command-palette', handleCustom)
    }
  }, [handleOpen])

  const navigate = (href: string) => {
    router.push(href)
    setOpen(false)
    setQuery('')
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setSelectedIndex((i) => Math.min(i + 1, flatItems.length - 1))
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setSelectedIndex((i) => Math.max(i - 1, 0))
    } else if (e.key === 'Enter') {
      const item = flatItems[selectedIndex]
      if (item) navigate(item.href)
    }
  }

  if (!open) return null

  let flatIndex = 0

  return (
    <div className="fixed inset-0 z-[200] flex items-start justify-center pt-[15vh] px-4">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-neutral-900/50 dark:bg-neutral-900/70 backdrop-blur-sm"
        onClick={() => setOpen(false)}
      />

      {/* Palette */}
      <div className="relative w-full max-w-xl bg-white dark:bg-neutral-800 rounded-xl shadow-xl border border-neutral-200 dark:border-neutral-700 overflow-hidden">
        {/* Search input */}
        <div className="flex items-center gap-3 px-4 py-3 border-b border-neutral-100 dark:border-neutral-700">
          <Search className="h-4 w-4 text-neutral-400 shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setSelectedIndex(0) }}
            onKeyDown={handleKeyDown}
            placeholder="Поиск по складу, товарам, заказам..."
            className="flex-1 bg-transparent text-sm text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 outline-none"
          />
          {query && (
            <button aria-label="Очистить" onClick={() => setQuery('')} className="text-neutral-400 hover:text-neutral-600 dark:hover:text-neutral-200">
              <X className="h-4 w-4" />
            </button>
          )}
          <kbd className="text-xs bg-neutral-100 dark:bg-neutral-700 text-neutral-400 px-1.5 py-0.5 rounded font-mono-sku">Esc</kbd>
        </div>

        {/* Results */}
        <div className="max-h-80 overflow-y-auto py-2">
          {typed && failed.length > 0 && (
            <div role="alert" className="flex items-center justify-between gap-3 px-4 py-2 text-sm text-neutral-700 dark:text-neutral-200">
              Поиск неполный: часть данных не загружена
              <Button size="sm" variant="secondary" onClick={() => failed.forEach((q) => q.refetch())}>Повторить</Button>
            </div>
          )}
          {Object.entries(grouped).length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-neutral-400">{searching ? 'Ищем…' : 'Ничего не найдено'}</p>
          ) : (
            Object.entries(grouped).map(([group, items]) => (
              <div key={group}>
                <p className="px-4 py-1.5 text-xs font-semibold text-neutral-400 dark:text-neutral-500 uppercase tracking-wide">
                  {group}
                </p>
                {items.map((item) => {
                  const iIdx = flatIndex++
                  return (
                    <button
                      key={item.id}
                      onClick={() => navigate(item.href)}
                      onMouseEnter={() => setSelectedIndex(iIdx)}
                      className={cn(
                        'flex items-center gap-3 w-full px-4 py-2.5 text-left transition-colors',
                        selectedIndex === iIdx
                          ? 'bg-primary-50 dark:bg-primary-900/30 text-primary-700 dark:text-primary-300'
                          : 'text-neutral-700 dark:text-neutral-200 hover:bg-neutral-50 dark:hover:bg-neutral-700/50'
                      )}
                    >
                      <span className={cn(
                        'shrink-0',
                        selectedIndex === iIdx ? 'text-primary-500' : 'text-neutral-400 dark:text-neutral-500'
                      )}>
                        {item.icon}
                      </span>
                      <span className="flex-1 min-w-0">
                        <span className="text-sm font-medium truncate block">{item.label}</span>
                        {item.sublabel && (
                          <span className="text-xs text-neutral-400 dark:text-neutral-500 font-mono-sku truncate block">
                            {item.sublabel}
                          </span>
                        )}
                      </span>
                    </button>
                  )
                })}
              </div>
            ))
          )}
        </div>

        {typed && !searching && more && (
          <p className="px-4 py-2 text-xs text-neutral-500 dark:text-neutral-400">Показаны первые 20 товаров и заказов. Уточните поиск, если нужного нет</p>
        )}

        {/* Footer */}
        <div className="px-4 py-2 border-t border-neutral-100 dark:border-neutral-700 flex items-center gap-4 text-xs text-neutral-400 dark:text-neutral-500">
          <span><kbd className="font-mono-sku">↑↓</kbd> навигация</span>
          <span><kbd className="font-mono-sku">↵</kbd> выбрать</span>
          <span><kbd className="font-mono-sku">Esc</kbd> закрыть</span>
        </div>
      </div>
    </div>
  )
}
