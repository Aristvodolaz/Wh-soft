'use client'

import { cn } from '@/shared/lib/cn'
import { Search, X } from 'lucide-react'
import { useEffect, useState, type ChangeEvent } from 'react'

interface SearchInputProps {
  value?: string
  onChange: (value: string) => void
  placeholder?: string
  debounce?: number
  className?: string
  disabled?: boolean
  /** Accessible name; defaults to the placeholder. */
  'aria-label'?: string
}

export function SearchInput({
  value: externalValue = '',
  onChange,
  placeholder = 'Поиск...',
  debounce = 300,
  className,
  disabled,
  'aria-label': ariaLabel,
}: SearchInputProps) {
  const [internalValue, setInternalValue] = useState(externalValue)

  useEffect(() => {
    setInternalValue(externalValue)
  }, [externalValue])

  useEffect(() => {
    // Only a change is reported: a new onChange on each render used to repeat the value and reset the table page.
    if (internalValue === externalValue) return
    const timer = setTimeout(() => {
      onChange(internalValue)
    }, debounce)
    return () => clearTimeout(timer)
  }, [internalValue, externalValue, debounce, onChange])

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    setInternalValue(e.target.value)
  }

  const handleClear = () => {
    setInternalValue('')
    onChange('')
  }

  return (
    <div className={cn('relative', className)}>
      <Search aria-hidden="true" className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-neutral-400 pointer-events-none" />
      <input
        type="text"
        disabled={disabled}
        aria-label={ariaLabel ?? placeholder}
        value={internalValue}
        onChange={handleChange}
        placeholder={placeholder}
        className={cn(
          'w-full h-9 rounded-md border border-neutral-300 bg-white pl-9 pr-8 text-base text-neutral-900 placeholder:text-neutral-400 dark:border-neutral-600 dark:bg-neutral-800 dark:text-neutral-100 dark:placeholder:text-neutral-500 disabled:cursor-not-allowed disabled:opacity-[var(--ds-opacity-disabled)]',
          'focus:outline-none focus:ring-2 focus:ring-primary-100 focus:border-primary-500',
          'transition-colors duration-150'
        )}
      />
      {internalValue && (
        <button
          type="button"
          aria-label="Очистить поиск"
          onClick={handleClear}
          className="absolute right-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}
