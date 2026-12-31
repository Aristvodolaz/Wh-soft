import { cva, type VariantProps } from 'class-variance-authority'
import { Loader2 } from 'lucide-react'
import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { cn } from '@/shared/lib/cn'

// Semantic tokens only (var(--ds-*)). Dark theme comes from the token layer, not from dark: classes.
const iconButtonVariants = cva(
  [
    'inline-flex shrink-0 items-center justify-center transition-colors duration-[var(--ds-motion-feedback)]',
    'rounded-[var(--ds-radius-control)] motion-reduce:transition-none',
    'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--ds-color-focus-ring)]',
    'disabled:cursor-not-allowed disabled:opacity-[var(--ds-opacity-disabled)]',
  ],
  {
    variants: {
      variant: {
        ghost: 'text-[color:var(--ds-color-text-secondary)] hover:bg-[var(--ds-color-interactive-hover)] active:bg-[var(--ds-color-interactive-pressed)]',
        secondary:
          'border border-[color:var(--ds-color-action-secondary-border)] bg-[var(--ds-color-action-secondary-background)] text-[color:var(--ds-color-action-secondary-text)] hover:bg-[var(--ds-color-action-secondary-background-hover)]',
        primary:
          'bg-[var(--ds-color-action-primary-background)] text-[color:var(--ds-color-action-primary-text)] hover:bg-[var(--ds-color-action-primary-background-hover)] active:bg-[var(--ds-color-action-primary-background-pressed)]',
        danger: 'bg-[var(--ds-color-action-destructive-background)] text-[color:var(--ds-color-action-destructive-text)] hover:opacity-90',
      },
      // lg is the handheld / touch size (48 px). Use density tokens when a handheld screen adopts it.
      size: { sm: 'h-8 w-8', md: 'h-10 w-10', lg: 'h-12 w-12' },
    },
    defaultVariants: { variant: 'ghost', size: 'md' },
  }
)

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children' | 'aria-label'>, VariantProps<typeof iconButtonVariants> {
  /** Required accessible name: an icon-only control has no visible text. */
  label: string
  icon: ReactNode
  loading?: boolean
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(
  ({ label, icon, variant, size, loading, disabled, className, type = 'button', ...props }, ref) => (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      className={cn(iconButtonVariants({ variant, size }), className)}
      {...props}
    >
      {loading ? <Loader2 aria-hidden="true" className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : <span aria-hidden="true" className="inline-flex">{icon}</span>}
    </button>
  )
)
IconButton.displayName = 'IconButton'
