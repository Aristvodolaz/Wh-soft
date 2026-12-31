import { AlertTriangle } from 'lucide-react'
import { cn } from '@/shared/lib/cn'

interface ErrorStateProps {
  title?: string
  description?: string
  /** Rendered below the text, usually a retry Button. */
  action?: React.ReactNode
  className?: string
}

// role="alert" announces the failure; the icon and the title carry the meaning, not the colour.
export function ErrorState({ title = 'Не удалось загрузить данные', description, action, className }: ErrorStateProps) {
  return (
    <div role="alert" className={cn('flex flex-col items-center justify-center gap-1 px-4 py-12 text-center', className)}>
      <AlertTriangle aria-hidden="true" className="mb-3 h-10 w-10 text-[color:var(--ds-color-status-danger-text)]" />
      <h3 className="text-base font-semibold text-[color:var(--ds-color-status-danger-text)]">{title}</h3>
      {description && <p className="max-w-sm text-sm text-[color:var(--ds-color-text-secondary)]">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}
