'use client'

import { useEffect, useRef, useState } from 'react'
import JsBarcode from 'jsbarcode'
import { Printer } from 'lucide-react'
import { Button, Card, CardContent, CardHeader, EmptyState, ErrorState, Input, Skeleton } from '@/shared/ui'
import { useAddRacks, useCells, useCreateZone, useZones } from '../api/use-micro'
import type { MicroCell, MicroZone } from '../api/micro-api'
import { errorMessage } from '../lib/format'
import { PageHeader } from './page-header'

/** Only the label area prints: everything else on the page is hidden for the print job. */
const PRINT_CSS = `
@media print {
  body * { visibility: hidden !important; }
  #zone-labels, #zone-labels * { visibility: visible !important; }
  #zone-labels { position: absolute; left: 0; top: 0; width: 100%; }
}`

const CODE_PATTERN = /^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/

const MAX_CELLS = 1000

function Label({ title, code }: { title: string; code: string }) {
  const svgRef = useRef<SVGSVGElement>(null)
  useEffect(() => {
    if (!svgRef.current) return
    JsBarcode(svgRef.current, code, { format: 'CODE128', width: 2, height: 48, displayValue: false, margin: 0 })
  }, [code])
  return (
    <div className="flex h-[40mm] w-[60mm] break-inside-avoid flex-col items-center justify-center gap-1 border border-black p-2 text-black">
      <p className="text-center text-sm font-semibold leading-tight">{title}</p>
      <svg ref={svgRef} aria-label={`Штрихкод ${code}`} className="max-h-[18mm] w-full" />
      <p className="font-mono text-base font-bold tracking-wider">{code}</p>
    </div>
  )
}

const RACK_FIELDS = [
  { key: 'racks', label: 'Стеллажей', max: 50 },
  { key: 'levels', label: 'Этажей', max: 20 },
  { key: 'cellsPerLevel', label: 'Ячеек на этаже', max: 50 },
] as const

function ZoneRacks({ zone, onPrint }: { zone: MicroZone; onPrint: (cells: MicroCell[]) => void }) {
  const cells = useCells(zone.id)
  const add = useAddRacks()
  const [values, setValues] = useState({ racks: '1', levels: '3', cellsPerLevel: '5' })
  const items = cells.data?.items ?? []
  const valid = RACK_FIELDS.every(({ key, max }) => {
    const n = Number(values[key])
    return Number.isInteger(n) && n >= 1 && n <= max
  })
  const total = valid ? Number(values.racks) * Number(values.levels) * Number(values.cellsPerLevel) : 0
  const racks = [...new Set(items.map((c) => c.rack))]

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!valid || total > MAX_CELLS) return
    try {
      await add.mutateAsync({
        zoneId: zone.id,
        racks: Number(values.racks),
        levels: Number(values.levels),
        cellsPerLevel: Number(values.cellsPerLevel),
      })
    } catch {
      // The error is shown below the form.
    }
  }

  return (
    <div className="flex w-full flex-col gap-4">
      <form className="flex flex-col gap-3" noValidate aria-label={`Стеллажи зоны ${zone.name}`} onSubmit={submit}>
        <div className="grid gap-3 sm:grid-cols-3">
          {RACK_FIELDS.map(({ key, label, max }) => (
            <Input
              key={key}
              label={label}
              type="number"
              inputMode="numeric"
              min={1}
              max={max}
              value={values[key]}
              onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
            />
          ))}
        </div>
        <p role="status" className="text-sm tabular-nums">
          {!valid
            ? 'Стеллажей 1–50, этажей 1–20, ячеек на этаже 1–50.'
            : total > MAX_CELLS
              ? `Получается ${total} ячеек. За один раз не больше ${MAX_CELLS}.`
              : `Будет добавлено ячеек: ${total}. Номер ячейки: стеллаж-этаж-место, например 01-02-05.`}
        </p>
        {add.isError && <ErrorState className="py-2" title="Стеллажи не добавлены" description={errorMessage(add.error)} />}
        <div className="flex flex-wrap gap-2">
          <Button write type="submit" loading={add.isPending} disabled={!valid || total > MAX_CELLS}>Добавить стеллажи</Button>
          {items.length > 0 && (
            <Button type="button" variant="secondary" onClick={() => onPrint(items)}>
              <Printer aria-hidden="true" className="h-4 w-4" /> Этикетки ячеек
            </Button>
          )}
        </div>
      </form>

      {cells.isLoading ? (
        <Skeleton className="h-24" />
      ) : cells.isError ? (
        <ErrorState action={<Button variant="secondary" onClick={() => cells.refetch()}>Повторить</Button>} />
      ) : (
        racks.map((rack) => {
          const inRack = items.filter((c) => c.rack === rack)
          // Top level first, as the rack stands.
          const levels = [...new Set(inRack.map((c) => c.level))].sort((a, b) => b - a)
          return (
            <div key={rack} className="flex flex-col gap-1">
              <h3 className="text-sm font-semibold">Стеллаж {rack}</h3>
              {levels.map((level) => (
                <div key={level} className="flex flex-wrap items-center gap-1">
                  <span className="w-16 text-sm text-[color:var(--ds-color-text-secondary)]">Этаж {level}</span>
                  {inRack.filter((c) => c.level === level).map((c) => (
                    <span key={c.code} className="rounded border border-[color:var(--ds-color-border-default)] px-2 py-1 font-mono text-xs tabular-nums">
                      {c.code}
                    </span>
                  ))}
                </div>
              ))}
            </div>
          )
        })
      )}
    </div>
  )
}

function CreateZoneForm() {
  const [name, setName] = useState('')
  const [code, setCode] = useState('')
  const [touched, setTouched] = useState(false)
  const create = useCreateZone()
  const errors = {
    name: name.trim() ? undefined : 'Укажите название зоны',
    code: code.trim() && CODE_PATTERN.test(code.trim()) && code.trim().length <= 20 ? undefined : 'Латиница, цифры и дефис, до 20 символов (например A-01)',
  }

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setTouched(true)
    if (errors.name || errors.code) return
    try {
      await create.mutateAsync({ name: name.trim(), code: code.trim().toUpperCase() })
      setName('')
      setCode('')
      setTouched(false)
      create.reset()
    } catch {
      // The error is shown below the form.
    }
  }

  return (
    <Card>
      <CardHeader>
        <h2 className="text-base font-semibold">Новая зона</h2>
      </CardHeader>
      <CardContent>
        <form className="flex flex-col gap-4" noValidate aria-label="Новая зона" onSubmit={submit}>
          <Input label="Название" value={name} onChange={(e) => setName(e.target.value)} maxLength={100} error={touched ? errors.name : undefined} />
          <Input label="Код на этикетке" value={code} onChange={(e) => setCode(e.target.value)} maxLength={20} error={touched ? errors.code : undefined} />
          {create.isError && <ErrorState className="py-2" title="Зона не создана" description={errorMessage(create.error)} />}
          <div>
            <Button write type="submit" loading={create.isPending}>Создать зону</Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

export function ZonesScreen() {
  const zones = useZones()
  const items = zones.data?.items ?? []
  const [openZone, setOpenZone] = useState<string | null>(null)
  const [cellPrint, setCellPrint] = useState<{ zone: MicroZone; cells: MicroCell[] } | null>(null)

  // Child label effects draw the barcodes before this one opens the print dialog.
  useEffect(() => {
    if (!cellPrint) return
    window.print()
    setCellPrint(null)
  }, [cellPrint])

  return (
    <>
      <style>{PRINT_CSS}</style>
      <PageHeader
        title="Зоны хранения"
        description="Зоны помогают находить товар на складе. В зоне можно завести стеллажи, этажи и ячейки — это необязательно."
        actions={
          items.length > 0 ? (
            <Button variant="secondary" onClick={() => window.print()}>
              <Printer aria-hidden="true" className="h-4 w-4" /> Этикетки зон
            </Button>
          ) : undefined
        }
      />

      <div className="grid gap-6 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
        <CreateZoneForm />

        <section aria-label="Список зон" className="flex flex-col gap-3">
          {zones.isLoading ? (
            <Skeleton className="h-40" />
          ) : zones.isError ? (
            <ErrorState action={<Button variant="secondary" onClick={() => zones.refetch()}>Повторить</Button>} />
          ) : items.length === 0 ? (
            <EmptyState title="Зон пока нет" description="Создайте первую зону слева. Товары без зоны хранятся в общей зоне." />
          ) : (
            <ul className="flex flex-col divide-y divide-[color:var(--ds-color-border-default)] rounded-md border border-[color:var(--ds-color-border-default)]">
              {items.map((z) => (
                <li key={z.id} className="flex flex-wrap items-center justify-between gap-2 p-4">
                  <div>
                    <p className="font-medium">{z.name}</p>
                    <p className="font-mono text-sm text-[color:var(--ds-color-text-secondary)]">{z.code}</p>
                  </div>
                  <p className="text-sm tabular-nums">
                    Стеллажей: {z.racks} · Ячеек: {z.cells} · Товаров: {z.products} · Всего единиц: {z.quantity}
                  </p>
                  <Button
                    variant="secondary"
                    aria-expanded={openZone === z.id}
                    onClick={() => setOpenZone(openZone === z.id ? null : z.id)}
                  >
                    {openZone === z.id ? 'Скрыть стеллажи' : 'Стеллажи и ячейки'}
                  </Button>
                  {openZone === z.id && <ZoneRacks zone={z} onPrint={(cells) => setCellPrint({ zone: z, cells })} />}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <section id="zone-labels" aria-label="Этикетки для печати" className="hidden print:flex print:flex-wrap print:gap-2">
        {cellPrint
          ? cellPrint.cells.map((c) => (
              <Label
                key={c.code}
                title={`${cellPrint.zone.name} · стеллаж ${c.rack}, этаж ${c.level}, ячейка ${c.position}`}
                code={`${cellPrint.zone.code}-${c.code}`}
              />
            ))
          : items.map((z) => <Label key={z.id} title={z.name} code={z.code} />)}
      </section>
    </>
  )
}
