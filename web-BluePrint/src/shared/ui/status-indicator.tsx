import { AlertTriangle, CheckCircle2, CircleDashed, Info, XCircle, type LucideIcon } from 'lucide-react'
import { cn } from '@/shared/lib/cn'

// Status is always text plus icon; colour alone never carries meaning.
const tones = {
  success: { Icon: CheckCircle2, className: 'text-success-700 dark:text-success-400' },
  warning: { Icon: AlertTriangle, className: 'text-warning-700 dark:text-warning-400' },
  danger: { Icon: XCircle, className: 'text-danger-700 dark:text-danger-400' },
  info: { Icon: Info, className: 'text-info-700 dark:text-info-400' },
  neutral: { Icon: CircleDashed, className: 'text-neutral-600 dark:text-neutral-400' },
} satisfies Record<string, { Icon: LucideIcon; className: string }>

export type StatusTone = keyof typeof tones

interface StatusIndicatorProps {
  tone: StatusTone
  children: React.ReactNode
  className?: string
}

export function StatusIndicator({ tone, children, className }: StatusIndicatorProps) {
  const { Icon, className: toneClass } = tones[tone]
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-sm font-medium', toneClass, className)}>
      <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />
      {children}
    </span>
  )
}
