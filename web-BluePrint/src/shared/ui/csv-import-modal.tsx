'use client'

import { useRef, useState } from 'react'
import { AlertTriangle, Check, FileText, Upload } from 'lucide-react'
import Papa from 'papaparse'
import toast from 'react-hot-toast'
import { errorMessage } from '@/features/micro/lib/format'
import { retryThrottled } from '@/shared/lib/retry-throttled'
import { Button } from './button'
import { Modal } from './modal'

export type CsvRow = Record<string, string | undefined>

/** Excel in Russian saves CSV in windows-1251; everything else is UTF-8. */
function decodeCsv(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return new TextDecoder('windows-1251').decode(bytes)
  }
}

const headerKey = (header: string) => header.replace(/\s+/g, '').toLowerCase()

interface CsvImportModalProps {
  title: string
  /** All the headers of the file, as the user should type them. */
  headers: string[]
  hint: React.ReactNode
  /** Columns shown before the import; the first one names the row in an error. Never a secret. */
  preview: string[]
  required: string[]
  /** Creates one row; what it throws is shown next to the line number. */
  importRow: (row: CsvRow) => Promise<unknown>
  /** After the last row, also when some were refused. */
  onImported: () => void
  onClose: () => void
}

export function CsvImportModal({ title, headers, hint, preview, required, importRow, onImported, onClose }: CsvImportModalProps) {
  const [rows, setRows] = useState<CsvRow[]>([])
  const [errors, setErrors] = useState<string[]>([])
  /** Headers of the file that no column of the import has: their data would be lost without a word. */
  const [unknown, setUnknown] = useState<string[]>([])
  /** Rows that met a record of the system or of a line above; nothing was written for them. */
  const [repeats, setRepeats] = useState<string[]>([])
  const [done, setDone] = useState<number | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const importing = done !== null
  const incomplete = (row: CsvRow) => required.some((key) => !row[key]?.trim())

  const onFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = '' // the same file can be chosen again
    if (!file) return
    try {
      const strange = new Set<string>()
      const { data } = Papa.parse<CsvRow>(decodeCsv(await file.arrayBuffer()), {
        header: true,
        skipEmptyLines: true,
        transformHeader: (header) => {
          const known = headers.find((name) => headerKey(name) === headerKey(header))
          if (!known && header.trim()) strange.add(header.trim())
          return known ?? header.trim()
        },
      })
      setUnknown([...strange])
      setErrors([])
      setRepeats([])
      setRows(data)
      if (!data.length) toast.error('Файл пустой или неверный формат')
    } catch {
      toast.error('Ошибка чтения CSV файла')
    }
  }

  const onImport = async () => {
    const failed: string[] = []
    const repeated: string[] = []
    for (const [i, row] of rows.entries()) {
      setDone(i)
      try {
        await retryThrottled(() => importRow(row))
      } catch (error) {
        const exists = (error as { response?: { data?: { code?: string } } }).response?.data?.code === 'ALREADY_EXISTS'
        ;(exists ? repeated : failed).push(`Строка ${i + 2}, ${row[preview[0]] || `без ${preview[0]}`}: ${errorMessage(error)}`)
      }
    }
    onImported()
    setDone(null)
    setErrors(failed)
    setRepeats(repeated)
    setRows([])
    const imported = rows.length - failed.length - repeated.length
    if (failed.length) {
      toast.error(`Импортировано: ${imported}, уже есть: ${repeated.length}, с ошибками: ${failed.length}`)
    } else if (repeated.length) {
      toast.success(`Импортировано: ${imported}, уже есть: ${repeated.length}`)
    } else {
      toast.success(`Импортировано: ${imported}`)
      onClose()
    }
  }

  return (
    // The rows go one by one: closing in the middle would hide which of them were refused.
    <Modal open onClose={() => { if (!importing) onClose() }} title={title} size="lg">
      <div className="p-6 space-y-4 text-[color:var(--ds-color-text-primary)]">
        <div className="rounded-lg border-2 border-dashed border-[color:var(--ds-color-border-strong)] p-6 text-center">
          <FileText aria-hidden className="h-10 w-10 text-[color:var(--ds-color-text-muted)] mx-auto mb-2" />
          <p className="text-sm text-[color:var(--ds-color-text-secondary)] mb-3">
            CSV с заголовками: <code className="font-mono-sku text-xs bg-[color:var(--ds-color-surface-sunken)] px-1 rounded">{headers.join(', ')}</code>. {hint}
          </p>
          <Button variant="secondary" size="sm" disabled={importing} onClick={() => fileRef.current?.click()}>
            <Upload className="h-4 w-4" /> Выбрать файл
          </Button>
          <input ref={fileRef} type="file" accept=".csv" aria-label="Файл CSV" className="hidden" onChange={onFileChange} />
        </div>

        {rows.length > 0 && (
          <div>
            <p className="flex items-center gap-2 mb-2 text-sm font-medium">
              <Check aria-hidden className="h-4 w-4 text-[color:var(--ds-color-status-success-text)]" />
              Найдено {rows.length} записей
            </p>
            <div className="border border-[color:var(--ds-color-border-default)] rounded-lg overflow-auto max-h-48">
              <table className="w-full text-xs">
                <thead className="bg-[color:var(--ds-color-surface-sunken)] text-[color:var(--ds-color-text-secondary)]">
                  <tr>
                    {preview.map((key) => <th key={key} className="px-3 py-2 text-left font-medium">{key}</th>)}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[color:var(--ds-color-border-default)]">
                  {rows.slice(0, 10).map((row, i) => (
                    <tr key={i} className={incomplete(row) ? 'bg-[color:var(--ds-color-status-danger-background)]' : ''}>
                      {preview.map((key) => <td key={key} className="px-3 py-1.5">{row[key]}</td>)}
                    </tr>
                  ))}
                  {rows.length > 10 && (
                    <tr>
                      <td colSpan={preview.length} className="px-3 py-2 text-[color:var(--ds-color-text-muted)] text-center">
                        ... и ещё {rows.length - 10} строк
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {unknown.length > 0 && (
              <p role="alert" className="text-xs text-[color:var(--ds-color-status-warning-text)] mt-1 flex items-center gap-1">
                <AlertTriangle aria-hidden className="h-3.5 w-3.5 shrink-0" />
                {`Неизвестные столбцы не будут импортированы: ${unknown.join(', ')}`}
              </p>
            )}
            {rows.some(incomplete) && (
              <p className="text-xs text-[color:var(--ds-color-status-danger-text)] mt-1 flex items-center gap-1">
                <AlertTriangle aria-hidden className="h-3.5 w-3.5" />
                {`Строки, где не заполнены ${required.join(', ')}, не будут импортированы: ${rows.filter(incomplete).length}`}
              </p>
            )}
          </div>
        )}

        {errors.length > 0 && (
          <div role="alert" className="max-h-48 overflow-y-auto rounded-lg border border-current p-3 text-xs text-[color:var(--ds-color-status-danger-text)]">
            <p className="mb-1 font-medium">Не импортировано:</p>
            {errors.map((text) => <p key={text}>{text}</p>)}
          </div>
        )}

        {repeats.length > 0 && (
          <div role="status" className="max-h-48 overflow-y-auto rounded-lg border border-[color:var(--ds-color-border-default)] p-3 text-xs text-[color:var(--ds-color-text-secondary)]">
            <p className="mb-1 font-medium">{`Уже есть, пропущено без изменений: ${repeats.length}`}</p>
            {repeats.map((text) => <p key={text}>{text}</p>)}
          </div>
        )}

        {importing && (
          <p role="status" className="text-sm text-[color:var(--ds-color-text-secondary)]">
            {`Обработано ${done} из ${rows.length}. Не закрывайте страницу: сервер принимает около 100 строк в минуту.`}
          </p>
        )}

        <div className="flex justify-end gap-3">
          <Button variant="secondary" disabled={importing} onClick={onClose}>
            {errors.length + repeats.length > 0 ? 'Закрыть' : 'Отмена'}
          </Button>
          <Button onClick={onImport} disabled={rows.length === 0} loading={importing}>
            Импортировать {rows.length > 0 ? `(${rows.length})` : ''}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
