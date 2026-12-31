'use client'

import { Input } from '@/shared/ui/input'
import { ScanLine } from 'lucide-react'

interface BarcodeScannerProps {
  onScan: (barcode: string) => void
  placeholder?: string
  label?: string
  disabled?: boolean
}

/** Takes a code from a hardware scanner (it types the characters and ends with Enter), typed by hand or pasted. */
export function BarcodeScanner({ onScan, placeholder = 'Поднесите штрихкод к сканеру...', label, disabled }: BarcodeScannerProps) {
  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    const barcode = e.currentTarget.value.trim()
    if (!barcode) return
    e.currentTarget.value = ''
    onScan(barcode)
  }

  return (
    <div className="relative">
      <Input
        label={label}
        placeholder={placeholder}
        onKeyDown={handleKeyDown}
        disabled={disabled}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
      />
      <ScanLine className="absolute right-3 top-8 h-4 w-4 text-neutral-400 pointer-events-none" />
    </div>
  )
}
