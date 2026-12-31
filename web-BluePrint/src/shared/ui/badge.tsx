import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/shared/lib/cn'

const badgeVariants = cva(
  'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium',
  {
    variants: {
      variant: {
        active: 'bg-success-50 text-success-700 dark:bg-success-950 dark:text-success-400',
        pending: 'bg-warning-50 text-warning-700 dark:bg-warning-950 dark:text-warning-400',
        'in-progress': 'bg-primary-50 text-primary-700 dark:bg-primary-950 dark:text-primary-300',
        completed: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300',
        cancelled: 'bg-danger-50 text-danger-700 dark:bg-danger-950 dark:text-danger-400',
        draft: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400',
        failed: 'bg-danger-50 text-danger-700 dark:bg-danger-950 dark:text-danger-400',
        shipped: 'bg-info-500 bg-opacity-10 text-info-700 dark:text-info-400',
        default: 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
)

interface BadgeProps extends VariantProps<typeof badgeVariants> {
  className?: string
  children: React.ReactNode
  dot?: boolean
}

export function Badge({ variant, className, children, dot = true }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)}>
      {dot && <span aria-hidden="true" className="text-[8px]">●</span>}
      {children}
    </span>
  )
}
