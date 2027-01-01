'use client'

import { useEffect, useRef } from 'react'
import JsBarcode from 'jsbarcode'

interface BarcodeLabelProps {
  /** Cell code (e.g. "A-01-02-03") */
  code: string
  /** Stored barcode of the cell; without one the label carries the code */
  barcode?: string | null
  /** Display label below the barcode */
  label?: string
  width?: number
  height?: number
  className?: string
  /** Extra attributes spread onto the <svg> element (e.g. data-* for print queries) */
  svgProps?: Record<string, string>
}

/** The scan looks the cell up by its stored barcode, else by its code: the label must carry exactly that text. */
export function BarcodeLabel({
  code,
  barcode,
  label,
  width = 2,
  height = 60,
  className = '',
  svgProps,
}: BarcodeLabelProps) {
  const svgRef = useRef<SVGSVGElement>(null)
  const value = barcode || code
  // Code 128 has no Cyrillic.
  const printable = /^[\x20-\x7e]+$/.test(value)

  useEffect(() => {
    if (!svgRef.current || !printable) return
    const draw = (format: string) =>
      JsBarcode(svgRef.current, value, { format, width, height, displayValue: true, fontSize: 11, textMargin: 2, margin: 6 })
    try {
      draw(/^\d{13}$/.test(value) ? 'EAN13' : 'CODE128')
    } catch {
      draw('CODE128') // thirteen digits with another check digit
    }
  }, [value, printable, width, height])

  return (
    <div className={['flex flex-col items-center gap-1', className].join(' ')}>
      <svg ref={svgRef} className="h-auto max-w-full" {...svgProps} />
      {!printable && (
        <p className="text-center text-xs text-danger-700 dark:text-danger-400">Штрихкода нет: в коде ячейки нужны латинские буквы и цифры</p>
      )}
      {label && (
        <p className="text-xs font-mono text-neutral-600 text-center leading-tight">{label}</p>
      )}
    </div>
  )
}
