'use client'

import { useCallback, useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import toast from 'react-hot-toast'
import { CheckCircle2, ClipboardList, Package } from 'lucide-react'
import { Role } from '@/entities/auth/types'
import { useAuthStore } from '@/features/auth/store/auth-store'
import { getOfflineSession, openOfflineSession, stopOfflineSession } from '@/shared/lib/offline/offline-session'
import { Sidebar } from './sidebar'
import { Topbar } from './topbar'
import { OfflineBanner } from '@/shared/ui/offline-banner'
import { CommandPalette } from '@/shared/ui/command-palette'
import { useWmsWebSocket } from '@/shared/hooks/use-websocket'
import type { WmsEvent } from '@/shared/hooks/use-websocket'

interface AppLayoutProps {
  children: React.ReactNode
}

export function AppLayout({ children }: AppLayoutProps) {
  const user = useAuthStore((s) => s.user)
  const warehouseId = useAuthStore((s) => s.selectedWarehouseId)
  const qc = useQueryClient()

  const onEvent = useCallback((e: WmsEvent) => {
    switch (e.type) {
      case 'task.assigned':
        qc.invalidateQueries({ queryKey: ['tasks'] })
        toast('Задача назначена', { icon: <ClipboardList aria-hidden="true" className="h-4 w-4" /> })
        break
      case 'task.started':
        qc.invalidateQueries({ queryKey: ['tasks'] })
        break
      case 'task.completed':
        qc.invalidateQueries({ queryKey: ['tasks'] })
        toast.success('Задача выполнена')
        break
      case 'task.failed':
        qc.invalidateQueries({ queryKey: ['tasks'] })
        toast.error('Задача завершилась с ошибкой')
        break
      case 'task.cancelled':
        qc.invalidateQueries({ queryKey: ['tasks'] })
        break
      case 'order.status_changed':
      case 'order.created':
      case 'order.shipped':
        qc.invalidateQueries({ queryKey: ['orders'] })
        toast('Статус заказа изменён', { icon: <Package aria-hidden="true" className="h-4 w-4" /> })
        break
      case 'order.item_added':
        qc.invalidateQueries({ queryKey: ['orders'] })
        break
      case 'inventory.moved':
      case 'inventory.changed':
        qc.invalidateQueries({ queryKey: ['inventory'] })
        break
      // Any write, also from terminals and automatic tasks, which publish no event of their own.
      case 'tasks.changed':
        qc.invalidateQueries({ queryKey: ['tasks'] })
        break
      case 'orders.changed':
        qc.invalidateQueries({ queryKey: ['orders'] })
        break
      case 'inventory.received':
        qc.invalidateQueries({ queryKey: ['inventory'] })
        toast('Товар принят на склад', { icon: <CheckCircle2 aria-hidden="true" className="h-4 w-4" /> })
        break
      case 'warehouse.utilization_updated':
        qc.invalidateQueries({ queryKey: ['dashboard'] })
        break
      default:
        break
    }
  }, [qc])

  useWmsWebSocket({ onEvent })

  useEffect(() => {
    // The server refuses the offline desk to an analyst.
    if (!user?.sub || !user.tenantId || !warehouseId || user.role === Role.ANALYST) {
      stopOfflineSession()
      return
    }
    const session = openOfflineSession(
      { tenantId: user.tenantId, userId: user.sub, warehouseId },
      () => useAuthStore.getState().accessToken,
    )
    return () => {
      session.stop()
      if (getOfflineSession() === session) stopOfflineSession()
    }
  }, [user?.sub, user?.tenantId, user?.role, warehouseId])

  return (
    <div className="flex h-screen overflow-hidden bg-neutral-50 dark:bg-neutral-900">
      <OfflineBanner />
      <CommandPalette />
      <Sidebar />
      <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
        <Topbar />
        <main className="flex-1 overflow-y-auto scrollbar-thin">
          {children}
        </main>
      </div>
    </div>
  )
}
