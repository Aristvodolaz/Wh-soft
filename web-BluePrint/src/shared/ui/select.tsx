import { cn } from '@/shared/lib/cn'
import { ChevronDown } from 'lucide-react'
import { forwardRef, useId, type SelectHTMLAttributes } from 'react'

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  label?: string
  helperText?: string
  error?: string
  placeholder?: string
}

export const Select = forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, label, helperText, error, placeholder, id, children, ...props }, ref) => {
    const autoId = useId()
    const selectId = id || label?.toLowerCase().replace(/\s+/g, '-') || autoId
    const describedBy = error ? `${selectId}-error` : helperText ? `${selectId}-help` : undefined

    return (
      <div className="flex flex-col gap-1.5">
        {label && (
          <label htmlFor={selectId} className="text-sm font-medium text-neutral-700 dark:text-neutral-200">
            {label}
            {props.required && <span className="text-[color:var(--ds-color-status-danger-text)] ml-1">*</span>}
          </label>
        )}
        <div className="relative">
          <select
            ref={ref}
            id={selectId}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className={cn(
              'w-full h-9 rounded-md border bg-white dark:bg-neutral-800 dark:text-neutral-100 pl-3 pr-9 text-base text-neutral-900 appearance-none',
              'transition-colors duration-150',
              'focus:outline-none focus:ring-2 focus:ring-primary-100 focus:border-primary-500',
              'disabled:bg-neutral-50 dark:disabled:bg-neutral-700 disabled:text-neutral-400 disabled:cursor-not-allowed',
              error ? 'border-danger-500' : 'border-neutral-300 dark:border-neutral-600',
              className
            )}
            {...props}
          >
            {placeholder && (
              <option value="" disabled>
                {placeholder}
              </option>
            )}
            {children}
          </select>
          <ChevronDown aria-hidden="true" className="absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-400 pointer-events-none" />
        </div>
        {error && <p id={`${selectId}-error`} className="text-xs text-danger-600 dark:text-danger-400">{error}</p>}
        {helperText && !error && <p id={`${selectId}-help`} className="text-xs text-neutral-500 dark:text-neutral-400">{helperText}</p>}
      </div>
    )
  }
)

Select.displayName = 'Select'
