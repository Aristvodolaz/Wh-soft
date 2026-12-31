'use client'

import { cn } from '@/shared/lib/cn'
import { X } from 'lucide-react'
import { useId, useRef } from 'react'
import { useOverlay } from './use-overlay'

interface DrawerProps {
  open: boolean
  onClose: () => void
  title?: string
  children: React.ReactNode
  className?: string
}

export function Drawer({ open, onClose, title, children, className }: DrawerProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const titleId = useId()
  useOverlay(open, onClose, panelRef)

  if (!open) return null

  return (
    // !my-0: a page spaces its children, and the margin left a strip above the backdrop.
    <div className="fixed inset-0 z-50 flex !my-0">
      {/* Backdrop */}
      <div
        className="flex-1 bg-neutral-900/40 backdrop-blur-sm"
        onClick={onClose}
      />
      {/* Panel */}
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? titleId : undefined}
        tabIndex={-1}
        className={cn(
          'w-[480px] bg-white dark:bg-neutral-800 shadow-xl flex flex-col h-full',
          'translate-x-0 transition-transform duration-[280ms] cubic-bezier(0.32,0,0,1)',
          className
        )}
      >
        {title && (
          <div className="flex items-center justify-between px-6 py-4 border-b border-neutral-100 dark:border-neutral-700 shrink-0">
            <h2 id={titleId} className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">{title}</h2>
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть"
              className="text-neutral-400 hover:text-neutral-600 transition-colors"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>
        )}
        <div className="flex-1 overflow-y-auto scrollbar-thin">{children}</div>
      </div>
    </div>
  )
}
