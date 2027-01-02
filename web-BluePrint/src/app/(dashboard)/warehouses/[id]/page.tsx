'use client'

import { useParams } from 'next/navigation'
import { useState, useEffect, useRef } from 'react'
import toast from 'react-hot-toast'
import {
  useWarehouse, useZones, useCellMap, useCreateZone, useBulkCreateCells, useCells,
  useUpdateCellLimits, useUpdateZone, useDeleteZone,
} from '@/features/warehouses/api/use-warehouses'
import { escapeHtml } from '@/shared/lib/escape-html'
import { Badge } from '@/shared/ui/badge'
import { Button } from '@/shared/ui/button'
import { Card } from '@/shared/ui/card'
import { Skeleton } from '@/shared/ui/skeleton'
import { ConfirmDialog } from '@/shared/ui/confirm-dialog'
import { Modal } from '@/shared/ui/modal'
import { Input } from '@/shared/ui/input'
import { Select } from '@/shared/ui/select'
import { FullPageSpinner } from '@/shared/ui/spinner'
import { EmptyState } from '@/shared/ui/empty-state'
import { ZONE_TYPE_LABELS, ZoneType } from '@/entities/warehouse/types'
import type { Zone, Cell } from '@/entities/warehouse/types'
import { useHasRole } from '@/shared/hooks/use-permissions'
import { Role } from '@/entities/auth/types'
import Link from 'next/link'
import { MapPin, Globe, Plus, Layers, QrCode, Printer, Barcode, Ruler, Pencil, Trash2, CheckSquare, Square } from 'lucide-react'
import { BarcodeLabel } from '@/widgets/inventory/barcode-label'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import { bulkCellsSchema, cellSpecs } from './form-schema'
import QRCode from 'qrcode'
import { ZoneEditForm } from '@/widgets/warehouse/zone-edit-form'
import { CellLimitsForm } from '@/widgets/warehouse/cell-limits-form'
import { ZoneHeatmap } from '@/widgets/warehouse/zone-heatmap'
import { zoneOccupancy } from '@/widgets/warehouse/zone-occupancy'
import { CellMap } from '@/widgets/warehouse/cell-map'
import { Warehouse3D } from '@/widgets/warehouse/warehouse-3d'
import { ErrorState } from '@/shared/ui/error-state'
import { QueryError } from '@/shared/ui/query-error'

const createZoneSchema = z.object({
  name: z.string().min(1, 'Обязательное поле'),
  code: z.string().min(1).regex(/^[A-Z0-9_-]+$/, 'Только заглавные буквы, цифры, - и _'),
  type: z.nativeEnum(ZoneType),
  description: z.string().optional(),
})
type CreateZoneForm = z.infer<typeof createZoneSchema>

type BulkCellsForm = z.infer<typeof bulkCellsSchema>

// ─── QR Modal ─────────────────────────────────────────────────────────────────

function QrModal({ zone, onClose }: { zone: Zone; onClose: () => void }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const payload = JSON.stringify({ type: 'zone', id: zone.id, code: zone.code })

  useEffect(() => {
    if (canvasRef.current) {
      QRCode.toCanvas(canvasRef.current, payload, { width: 200, margin: 2 }, (err) => {
        if (err) console.error(err)
      })
    }
  }, [payload])

  const handlePrint = () => {
    const canvas = canvasRef.current
    if (!canvas) return
    const dataUrl = canvas.toDataURL()
    const win = window.open('', '_blank')
    if (!win) return
    win.document.write(`
      <html><head><title>QR — ${escapeHtml(zone.code)}</title>
      <style>body{margin:0;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;font-family:monospace}
      img{width:200px;height:200px}h2{margin:8px 0 4px}p{color:#666;font-size:12px;margin:0}</style></head>
      <body><img src="${dataUrl}"/><h2>${escapeHtml(zone.name)}</h2><p>${escapeHtml(zone.code)}</p></body></html>
    `)
    win.document.close()
    win.print()
  }

  return (
    <Modal open onClose={onClose} title={`QR-код — ${zone.name}`}>
      <div className="p-6 flex flex-col items-center gap-4">
        <canvas ref={canvasRef} className="border rounded-lg" />
        <div className="text-center">
          <p className="font-semibold text-neutral-900 dark:text-neutral-100">{zone.name}</p>
          <p className="font-mono text-sm text-neutral-400">{zone.code}</p>
        </div>
        <div className="flex gap-3">
          <Button variant="secondary" onClick={onClose}>Закрыть</Button>
          <Button onClick={handlePrint}>
            <Printer className="h-4 w-4" /> Печать
          </Button>
        </div>
      </div>
    </Modal>
  )
}

// ─── Cell labels print modal ────────────────────────────────────────────────────────

interface PrintModalProps {
  cells: Cell[]
  zoneName: string
  onClose: () => void
}

function CellPrintModal({ cells, zoneName, onClose }: PrintModalProps) {
  const [selected, setSelected] = useState<Set<string>>(() => new Set(cells.map((c) => c.id)))
  const [cols, setCols] = useState<2 | 3 | 4>(3)

  const allSelected = selected.size === cells.length
  const toggleAll = () =>
    setSelected(allSelected ? new Set() : new Set(cells.map((c) => c.id)))

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) {
        next.delete(id)
      } else {
        next.add(id)
      }
      return next
    })

  const toPrint = cells.filter((c) => selected.has(c.id))

  const handlePrint = () => {
    const win = window.open('', '_blank')
    if (!win) return

    // Collect SVG strings from DOM
    const svgNodes = document.querySelectorAll<SVGElement>('[data-cell-barcode]')
    const svgMap: Record<string, string> = {}
    svgNodes.forEach((el) => {
      const id = el.getAttribute('data-cell-barcode') ?? ''
      svgMap[id] = el.outerHTML
    })

    const labels = toPrint.map((c) => {
      const svg = svgMap[c.id] ?? ''
      return `
        <div class="label">
          ${svg}
          <p class="code">${escapeHtml(c.code)}</p>
        </div>`
    }).join('')

    win.document.write(`
      <!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8">
        <title>Штрихкоды ячеек — ${escapeHtml(zoneName)}</title>
        <style>
          * { box-sizing: border-box; margin: 0; padding: 0; }
          body { font-family: monospace; padding: 12px; }
          h2 { font-size: 13px; margin-bottom: 12px; color: #444; }
          .grid {
            display: grid;
            grid-template-columns: repeat(${cols}, 1fr);
            gap: 8px;
          }
          .label {
            display: flex;
            flex-direction: column;
            align-items: center;
            border: 1px solid #ddd;
            border-radius: 4px;
            padding: 6px;
            page-break-inside: avoid;
          }
          .label svg { width: 100%; max-width: 240px; height: auto; }
          .code { font-size: 9px; color: #555; margin-top: 3px; text-align: center; }
          @media print {
            body { padding: 4mm; }
            .grid { gap: 4px; }
          }
        </style>
      </head>
      <body>
        <h2>Штрихкоды ячеек — ${escapeHtml(zoneName)} (${toPrint.length} шт.)</h2>
        <div class="grid">${labels}</div>
        <script>window.onload = () => window.print()<\/script>
      </body>
      </html>
    `)
    win.document.close()
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={`Печать ШК ячеек — ${zoneName}`}
      size="lg"
    >
      <div className="flex flex-col h-full">
        {/* Toolbar */}
        <div className="px-6 py-3 border-b border-neutral-100 dark:border-neutral-700 flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3">
            <button
              onClick={toggleAll}
              className="flex items-center gap-1.5 text-sm text-neutral-600 hover:text-neutral-900"
            >
              {allSelected
                ? <CheckSquare className="h-4 w-4 text-primary-600" />
                : <Square className="h-4 w-4" />}
              {allSelected ? 'Снять всё' : 'Выбрать всё'}
            </button>
            <span className="text-xs text-neutral-400">
              {selected.size} / {cells.length} выбрано
            </span>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-neutral-500">Колонок:</span>
            {([2, 3, 4] as const).map((n) => (
              <button
                key={n}
                onClick={() => setCols(n)}
                aria-pressed={cols === n}
                className={[
                  'w-7 h-7 rounded text-xs font-medium border transition-colors',
                  cols === n
                    ? 'bg-primary-600 text-white border-primary-600'
                    : 'border-neutral-200 dark:border-neutral-700 text-neutral-600 hover:border-primary-300',
                ].join(' ')}
              >
                {n}
              </button>
            ))}
          </div>
        </div>

        {/* Grid preview */}
        <div
          className="p-4 overflow-y-auto max-h-[52vh] bg-neutral-50 dark:bg-neutral-900/40"
          style={{ display: 'grid', gridTemplateColumns: `repeat(${cols}, 1fr)`, gap: '10px' }}
        >
          {cells.map((cell) => {
            const isOn = selected.has(cell.id)
            return (
              <button
                key={cell.id}
                onClick={() => toggle(cell.id)}
                aria-pressed={isOn}
                className={[
                  'flex flex-col items-center border rounded-lg p-2 transition-all bg-white dark:bg-neutral-800',
                  isOn
                    ? 'border-primary-400 shadow-sm ring-1 ring-primary-200'
                    : 'border-neutral-200 dark:border-neutral-700 opacity-40',
                ].join(' ')}
              >
                <BarcodeLabel
                  code={cell.code}
                  barcode={cell.barcode}
                  label={cell.code}
                  width={1.4}
                  height={44}
                  svgProps={{ 'data-cell-barcode': cell.id } as Record<string, string>}
                />
              </button>
            )
          })}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-neutral-100 dark:border-neutral-700 flex items-center justify-between">
          <p className="text-sm text-neutral-500">
            Будет напечатано:{' '}
            <span className="font-semibold text-neutral-800 dark:text-neutral-100">{toPrint.length}</span> этикеток
          </p>
          <div className="flex gap-3">
            <Button variant="secondary" onClick={onClose}>Закрыть</Button>
            <Button onClick={handlePrint} disabled={toPrint.length === 0}>
              <Printer className="h-4 w-4" />
              Печать {toPrint.length > 0 ? `(${toPrint.length})` : ''}
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  )
}

// ─── Zone Cells Button ─────────────────────────────────────────────────────────

function ZoneCellsButton({
  warehouseId,
  zone,
  label,
  title,
  icon,
  write,
  onLoaded,
}: {
  warehouseId: string
  zone: Zone
  label: string
  title: string
  icon: React.ReactNode
  write?: boolean
  onLoaded: (cells: Cell[]) => void
}) {
  const [enabled, setEnabled] = useState(false)
  const { data: cells, isFetching, refetch } = useCells(warehouseId, zone.id)

  const handleClick = async () => {
    if (cells?.length) return onLoaded(cells)
    setEnabled(true)
    const loaded = await refetch()
    setEnabled(false)
    if (loaded.data?.length) onLoaded(loaded.data)
    else toast.error(loaded.isError ? `Не удалось загрузить ячейки. Нажмите «${label}» ещё раз` : 'В этой зоне нет ячеек')
  }

  return (
    <Button
      write={write}
      size="xs"
      variant="secondary"
      onClick={handleClick}
      loading={isFetching && enabled}
      title={title}
    >
      {icon}
      {label}
    </Button>
  )
}

// ─── Main page ─────────────────────────────────────────────────────────────────

export default function WarehousePage() {
  const { id } = useParams<{ id: string }>()
  const warehouseQuery = useWarehouse(id)
  const { data: warehouse, isLoading: wLoading } = warehouseQuery
  const zonesQuery = useZones(id)
  const { data: zones, isLoading: zLoading } = zonesQuery
  const { data: cellMap, isError: cellMapFailed, refetch: refetchCellMap } = useCellMap(id)
  const canEdit = useHasRole(Role.SUPER_ADMIN, Role.WAREHOUSE_ADMIN)
  const createZone = useCreateZone()
  const bulkCreateCells = useBulkCreateCells()
  const updateLimits = useUpdateCellLimits()
  const updateZone = useUpdateZone()
  const deleteZone = useDeleteZone()

  const [zoneOpen, setZoneOpen] = useState(false)
  const [cellsOpen, setCellsOpen] = useState<Zone | null>(null)
  const [limitsOf, setLimitsOf] = useState<{ zone: Zone; cells: Cell[] } | null>(null)
  const [editZone, setEditZone] = useState<Zone | null>(null)
  const [dropZone, setDropZone] = useState<Zone | null>(null)
  const [qrZone, setQrZone] = useState<Zone | null>(null)
  const [printState, setPrintState] = useState<{ cells: Cell[]; zoneName: string } | null>(null)

  const zoneForm = useForm<CreateZoneForm>({
    resolver: zodResolver(createZoneSchema),
    defaultValues: { type: ZoneType.STORAGE },
  })

  const cellsForm = useForm<z.input<typeof bulkCellsSchema>, unknown, BulkCellsForm>({
    resolver: zodResolver(bulkCellsSchema),
    defaultValues: { template: 'A-{row}-{rack}-{shelf}', rows: 10, racks: 6, shelves: 4 },
  })

  const onCreateZone = (data: CreateZoneForm) => {
    createZone.mutate({ warehouseId: id, ...data }, {
      onSuccess: () => { setZoneOpen(false); zoneForm.reset() },
    })
  }

  const onBulkCells = (data: BulkCellsForm) => {
    if (!cellsOpen) return
    const cells = cellSpecs(data)
    const zoneName = cellsOpen.name
    bulkCreateCells.mutate(
      { warehouseId: id, zoneId: cellsOpen.id, cells },
      {
        onSuccess: (res) => {
          setCellsOpen(null)
          cellsForm.reset()
          if (res?.cells?.length) setPrintState({ cells: res.cells, zoneName })
        },
      },
    )
  }

  if (wLoading) return <FullPageSpinner />
  if (warehouseQuery.isLoadingError) return <QueryError query={warehouseQuery} title="Не удалось загрузить склад" />
  if (!warehouse) return <div className="p-6"><EmptyState title="Склад не найден" /></div>

  const totalCells = Number(cellsForm.watch('rows')) * Number(cellsForm.watch('racks')) * Number(cellsForm.watch('shelves'))

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center gap-2 text-sm text-neutral-500">
        <Link href="/warehouses" className="hover:text-neutral-700">Склады</Link>
        <span>/</span>
        <span className="text-neutral-900 dark:text-neutral-100 font-medium">{warehouse.name}</span>
      </div>

      <div className="flex items-start justify-between">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">{warehouse.name}</h1>
            <Badge variant={warehouse.isActive ? 'active' : 'cancelled'}>
              {warehouse.isActive ? 'Активен' : 'Неактивен'}
            </Badge>
          </div>
          <div className="flex items-center gap-4 mt-2">
            {warehouse.city && (
              <div className="flex items-center gap-1 text-sm text-neutral-500">
                <MapPin className="h-4 w-4" />
                {warehouse.city}{warehouse.country && `, ${warehouse.country}`}
              </div>
            )}
            <div className="flex items-center gap-1 text-sm text-neutral-500">
              <Globe className="h-4 w-4" />
              {warehouse.timezone}
            </div>
            <span className="font-mono text-sm text-neutral-400">{warehouse.code}</span>
          </div>
        </div>
      </div>

      {/* Zones */}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <h2 className="text-lg font-semibold text-neutral-900 dark:text-neutral-100">
            Зоны склада {!zLoading && zones && `(${zones.length})`}
          </h2>
          {canEdit && (
            <Button write size="sm" onClick={() => setZoneOpen(true)}>
              <Plus className="h-4 w-4" />
              Добавить зону
            </Button>
          )}
        </div>

        {zLoading ? (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <Card key={i} className="p-4">
                <Skeleton className="h-5 w-24 mb-2" />
                <Skeleton className="h-4 w-16" />
              </Card>
            ))}
          </div>
        ) : zonesQuery.isLoadingError ? (
          <QueryError query={zonesQuery} title="Не удалось загрузить зоны" />
        ) : !zones?.length ? (
          <EmptyState title="Нет зон" description="Добавьте зоны для организации склада" />
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {zones.map((zone) => (
              <Card key={zone.id} className="p-4">
                <div className="flex items-center justify-between mb-2">
                  <h3 className="font-semibold text-neutral-900 dark:text-neutral-100">{zone.name}</h3>
                  <Badge variant={zone.isActive ? 'active' : 'cancelled'} dot={false}>
                    {ZONE_TYPE_LABELS[zone.type] ?? zone.type}
                  </Badge>
                </div>
                <p className="font-mono text-sm text-neutral-400 mb-3">{zone.code}</p>
                {zone.description && (
                  <p className="text-sm text-neutral-500 mb-3">{zone.description}</p>
                )}
                <div className="flex gap-2 flex-wrap">
                  {canEdit && (
                    <Button
                      write
                      size="xs"
                      variant="secondary"
                      onClick={() => { setCellsOpen(zone); cellsForm.reset() }}
                    >
                      <Layers className="h-3 w-3" />
                      Добавить ячейки
                    </Button>
                  )}
                  <Button
                    size="xs"
                    variant="secondary"
                    onClick={() => setQrZone(zone)}
                  >
                    <QrCode className="h-3 w-3" />
                    QR
                  </Button>
                  <ZoneCellsButton
                    warehouseId={id}
                    zone={zone}
                    label="ШК"
                    title="Печать штрихкодов ячеек"
                    icon={<Barcode className="h-3 w-3" />}
                    onLoaded={(cells) => setPrintState({ cells, zoneName: zone.name })}
                  />
                  {canEdit && (
                    <ZoneCellsButton
                      warehouseId={id}
                      zone={zone}
                      write
                      label="Размеры"
                      title="Размеры и пределы ячеек"
                      icon={<Ruler className="h-3 w-3" />}
                      onLoaded={(cells) => setLimitsOf({ zone, cells })}
                    />
                  )}
                  {canEdit && (
                    <>
                      <Button write size="xs" variant="secondary" aria-label={`Изменить зону: ${zone.name}`} onClick={() => setEditZone(zone)}>
                        <Pencil aria-hidden className="h-3 w-3" />
                        Изменить
                      </Button>
                      <Button
                        write
                        size="xs"
                        variant="secondary"
                        aria-label={`Удалить зону: ${zone.name}`}
                        loading={deleteZone.isPending && deleteZone.variables.zoneId === zone.id}
                        onClick={() => setDropZone(zone)}
                      >
                        <Trash2 aria-hidden className="h-3 w-3 text-danger-500" />
                        Удалить
                      </Button>
                    </>
                  )}
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>

      {/* Live occupancy */}
      {zones && zones.length > 0 && (cellMap ? (
        <>
          <ZoneHeatmap zones={zones} occupancy={zoneOccupancy(cellMap)} />
          <Warehouse3D zones={zones} cells={cellMap} />
          <CellMap zones={zones} cells={cellMap} />
        </>
      ) : cellMapFailed ? (
        <ErrorState
          title="Не удалось загрузить карту ячеек"
          action={<Button variant="secondary" onClick={() => refetchCellMap()}>Повторить</Button>}
        />
      ) : (
        <Skeleton className="h-48 w-full" />
      ))}

      {/* Create Zone Modal */}
      <Modal open={zoneOpen} onClose={() => setZoneOpen(false)} title="Новая зона">
        <form onSubmit={zoneForm.handleSubmit(onCreateZone)} className="p-6 space-y-4">
          <Input
            label="Название"
            placeholder="Зона хранения A"
            error={zoneForm.formState.errors.name?.message}
            required
            {...zoneForm.register('name')}
          />
          <Input
            label="Код"
            placeholder="ZONE-A"
            error={zoneForm.formState.errors.code?.message}
            required
            {...zoneForm.register('code')}
          />
          <Select label="Тип зоны" {...zoneForm.register('type')}>
            {Object.values(ZoneType).map((t) => (
              <option key={t} value={t}>{ZONE_TYPE_LABELS[t]}</option>
            ))}
          </Select>
          <Input label="Описание" placeholder="Описание зоны..." {...zoneForm.register('description')} />
          <div className="flex justify-end gap-3 pt-2">
            <Button variant="secondary" type="button" onClick={() => setZoneOpen(false)}>Отмена</Button>
            <Button write type="submit" loading={createZone.isPending}>Создать</Button>
          </div>
        </form>
      </Modal>

      {editZone && (
        <ZoneEditForm
          zone={editZone}
          busy={updateZone.isPending}
          onSave={(dto) =>
            updateZone.mutate({ warehouseId: id, zoneId: editZone.id, ...dto }, { onSuccess: () => setEditZone(null) })
          }
          onClose={() => setEditZone(null)}
        />
      )}

      <ConfirmDialog
        open={!!dropZone}
        onClose={() => setDropZone(null)}
        onConfirm={() => dropZone && deleteZone.mutate({ warehouseId: id, zoneId: dropZone.id })}
        title="Удалить зону?"
        confirmLabel="Удалить зону"
        danger
      >
        Зона «{dropZone?.name}» ({dropZone?.code}) будет удалена вместе с ячейками, вернуть её нельзя. Если в ячейках
        уже были остатки, движения, задания или пересчёты, система откажет.
      </ConfirmDialog>

      {/* Bulk Create Cells Modal */}
      <Modal
        open={!!cellsOpen}
        onClose={() => setCellsOpen(null)}
        title={`Создать ячейки — ${cellsOpen?.name ?? ''}`}
      >
        <form onSubmit={cellsForm.handleSubmit(onBulkCells)} className="p-6 space-y-4">
          <Input
            label="Шаблон кода"
            placeholder="A-{row}-{rack}-{shelf}"
            helperText="Доступные переменные: {row}, {rack}, {shelf}"
            error={cellsForm.formState.errors.template?.message}
            {...cellsForm.register('template')}
          />
          <div className="grid grid-cols-3 gap-3">
            <Input
              label="Рядов"
              type="number"
              min="1"
              max="100"
              error={cellsForm.formState.errors.rows?.message}
              {...cellsForm.register('rows')}
            />
            <Input
              label="Стеллажей"
              type="number"
              min="1"
              max="100"
              error={cellsForm.formState.errors.racks?.message}
              {...cellsForm.register('racks')}
            />
            <Input
              label="Полок"
              type="number"
              min="1"
              max="50"
              error={cellsForm.formState.errors.shelves?.message}
              {...cellsForm.register('shelves')}
            />
          </div>
          <p className="text-sm text-neutral-500">
            Будет создано: <span className="font-semibold text-neutral-900 dark:text-neutral-100">{totalCells}</span> ячеек
          </p>
          <div className="flex justify-end gap-3 pt-2">
            <Button variant="secondary" type="button" onClick={() => setCellsOpen(null)}>Отмена</Button>
            <Button write type="submit" loading={bulkCreateCells.isPending}>
              Создать {totalCells} ячеек
            </Button>
          </div>
        </form>
      </Modal>

      {limitsOf && (
        <CellLimitsForm
          zoneName={limitsOf.zone.name}
          cells={limitsOf.cells}
          busy={updateLimits.isPending}
          onSave={(limits) => updateLimits.mutateAsync({ warehouseId: id, zoneId: limitsOf.zone.id, ...limits })}
          onClose={() => setLimitsOf(null)}
        />
      )}

      {/* Cell labels print modal */}
      {printState && (
        <CellPrintModal
          cells={printState.cells}
          zoneName={printState.zoneName}
          onClose={() => setPrintState(null)}
        />
      )}

      {/* QR Code Modal */}
      {qrZone && <QrModal zone={qrZone} onClose={() => setQrZone(null)} />}
    </div>
  )
}
