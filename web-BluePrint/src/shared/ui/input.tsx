import { cn } from '@/shared/lib/cn'
import { forwardRef, useId, type InputHTMLAttributes } from 'react'

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  label?: string
  helperText?: string
  error?: string
  leftIcon?: React.ReactNode
  rightIcon?: React.ReactNode
}

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className, label, helperText, error, leftIcon, rightIcon, id, ...props }, ref) => {
    const inputId = id || label?.toLowerCase().replace(/\s+/g, '-')
    const autoId = useId()
    const baseId = inputId ?? autoId
    const describedBy = [error && `${baseId}-error`, helperText && !error && `${baseId}-help`].filter(Boolean).join(' ') || undefined

    return (
      <div className="flex flex-col gap-1.5">
        {label && (
          <label
            htmlFor={inputId}
            className="text-sm font-medium text-neutral-700 dark:text-neutral-200"
          >
            {label}
            {props.required && <span className="text-[color:var(--ds-color-status-danger-text)] ml-1">*</span>}
          </label>
        )}
        <div className="relative">
          {leftIcon && (
            <div className="absolute inset-y-0 left-3 flex items-center pointer-events-none text-neutral-400">
              {leftIcon}
            </div>
          )}
          <input
            ref={ref}
            id={inputId}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            className={cn(
              'w-full h-9 rounded-md border bg-white dark:bg-neutral-800 px-3 text-base text-neutral-900 dark:text-neutral-100 placeholder:text-neutral-400 dark:placeholder:text-neutral-500',
              'transition-colors duration-150',
              'focus:outline-none focus:ring-2 focus:ring-primary-100 focus:border-primary-500',
              'disabled:bg-neutral-50 dark:disabled:bg-neutral-700 disabled:text-neutral-400 disabled:cursor-not-allowed',
              error
                ? 'border-danger-500 focus:ring-danger-100 focus:border-danger-500'
                : 'border-neutral-300 dark:border-neutral-600',
              leftIcon && 'pl-10',
              rightIcon && 'pr-10',
              className
            )}
            {...props}
          />
          {rightIcon && (
            <div className="absolute inset-y-0 right-3 flex items-center pointer-events-none text-neutral-400">
              {rightIcon}
            </div>
          )}
        </div>
        {error && <p id={`${baseId}-error`} className="text-xs text-danger-600 dark:text-danger-400">{error}</p>}
        {helperText && !error && (
          <p id={`${baseId}-help`} className="text-xs text-neutral-500 dark:text-neutral-400">{helperText}</p>
        )}
      </div>
    )
  }
)

Input.displayName = 'Input'
