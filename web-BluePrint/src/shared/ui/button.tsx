import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/shared/lib/cn'
import { Loader2 } from 'lucide-react'
import { useWriteBlock } from '@/shared/lib/write-block'
import { forwardRef, type ButtonHTMLAttributes } from 'react'

/** Also for a link that looks like a button: a button inside a link is two controls in one. */
export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 font-medium transition-all duration-100 disabled:cursor-not-allowed disabled:opacity-[var(--ds-opacity-disabled)] motion-reduce:transition-none motion-reduce:active:scale-100 focus:outline-none focus:ring-2 focus:ring-offset-2 dark:focus:ring-offset-neutral-900',
  {
    variants: {
      variant: {
        primary:
          'bg-primary-600 text-white hover:bg-primary-700 active:bg-primary-800 active:scale-[0.98] focus:ring-primary-500 shadow-xs',
        secondary:
          'border border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50 hover:border-neutral-400 focus:ring-primary-500 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100 dark:hover:bg-neutral-700',
        ghost:
          'text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 focus:ring-primary-500 dark:text-neutral-300 dark:hover:bg-neutral-800 dark:hover:text-neutral-50',
        danger:
          'bg-danger-600 text-white hover:bg-danger-700 active:bg-danger-700 active:brightness-90 active:scale-[0.98] focus:ring-danger-500 shadow-xs',
        success:
          'bg-success-700 text-white hover:brightness-90 active:brightness-75 active:scale-[0.98] focus:ring-success-500 shadow-xs',
        warning:
          'bg-warning-700 text-white hover:brightness-90 active:brightness-75 active:scale-[0.98] focus:ring-warning-500 shadow-xs',
      },
      size: {
        xs: 'h-7 px-[10px] text-xs rounded-md',
        sm: 'h-8 px-3 text-sm rounded-md',
        md: 'h-9 px-4 text-base rounded-md',
        lg: 'h-11 px-5 text-md rounded-md',
        xl: 'h-12 px-6 text-md rounded-lg',
        icon: 'h-9 w-9 rounded-md',
        'icon-sm': 'h-8 w-8 rounded-md',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'md',
    },
  }
)

interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  loading?: boolean
  /** The action changes company data: off, with the reason, while the subscription allows only reading. */
  write?: boolean
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, loading, disabled, write, title, children, ...props }, ref) => {
    const reason = useWriteBlock()
    const blocked = write ? reason : null
    // The own title stays first: an icon button may have no other name.
    const hint = blocked && title ? `${title}. ${blocked}` : blocked ?? title
    return (
      <button
        ref={ref}
        className={cn(buttonVariants({ variant, size }), className)}
        disabled={disabled || loading || !!blocked}
        title={hint}
        aria-busy={loading || undefined}
        {...props}
      >
        {loading && <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" />}
        {children}
      </button>
    )
  }
)

Button.displayName = 'Button'
